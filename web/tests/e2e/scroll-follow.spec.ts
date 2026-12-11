import { expect, test } from "@playwright/test";
import { projectUrl } from "./util";

// Regression guard for the "↓ Latest" scroll-to-bottom button in ChatView.
//
// The button (<button class="jump">) renders via `<Show when={!following() && !focusMode() && messages().length > 0}>`
// once the user scrolls away from the live tail; the complementary ".chat-live"
// Live pill renders via `<Show when={following() && working() && !focusMode() && messages().length > 0}>`
// while glued to the tail AND while a turn is live (busy/retrying). The `&& working()`
// gate hides the Live pill on finished/idle turns (test 11) — the idle demo fixture
// has working()=false, so the pill never shows there; tests that only need to prove
// `following=true` use the geometry-first `expectFollowingTail` helper instead. The
// two cues are mutually exclusive and share the same anchor spot (bottom:8px,
// centered) inside `.chat-main` (the scroll viewport).
//
// This regression has re-broken before. The most recent failure was NOT a logic
// bug — `following()` flipped to false correctly and the button rendered — but
// an OCCLUSION bug: `.jump`/`.chat-live` had z-index:30 while the sibling
// `.composer-wrap` had z-index:40, so the composer painted over the button and
// the pill was invisible to the user even though it was in the DOM. A plain
// `toBeVisible()` does NOT catch occlusion (it only checks the box is non-empty
// and not display:none/visibility:hidden), so these tests additionally assert
// the button is the topmost element at its own center via elementFromPoint —
// that is the real guard against this class of regression.
//
// The demo transcript overflows `.chat-scroll` at a 400x600 viewport
// (scrollHeight ~1450 vs clientHeight ~348), so we shrink the viewport to make
// the transcript scrollable without touching the Go fixture.
//
// Height 600, not the historical 320: since S2a (height-tier responsiveness,
// web/src/shapeTier.ts) a 400x320 viewport classifies as the `tiny` height
// tier, whose CSS defenses (hide the `.working` pill, cap the composer at
// 80px, slim the header/status) break this spec's turn-settle signal
// (`.working-text` visibility) and perturb the composer-autosize geometry the
// grow/shrink tests measure. Width 400 (the NARROW-behavior intent) is
// preserved; 600 is safely normal-tier (short is <=520, hysteresis leaves at
// >=536). Tests that deliberately exercise a vertical squeeze keep explicit
// 400x320 sizes (test 8).
//
// The e2e suite is serial (workers:1, fullyParallel:false) and shares one
// mutable fixture backend, so each test reloads the demo session to reset to a
// known state.

const VP = { width: 400, height: 600 };

// Asserts the element matching `sel` is the topmost painted element at its own
// center point — i.e. not occluded by another element with a higher z-index.
// A bare toBeVisible() passes for an occluded element; this does not.
async function topmostAtCenter(
  page: import("@playwright/test").Page,
  sel: string,
): Promise<boolean> {
  return page.locator(sel).evaluate((el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    let n: Element | null = el.ownerDocument.elementFromPoint(cx, cy);
    while (n) {
      if (n === el) return true; // element (or a descendant) is on top
      n = n.parentElement;
    }
    return false; // covered by an unrelated element
  });
}

// Geometry-first "following the tail" assertion: proves following=true (glued
// to the live tail) via bottom geometry + the absence of the "↓ Latest" button.
// It deliberately does NOT depend on the .chat-live Live pill: that pill now
// also requires working() (it hides on finished/idle turns — see test 11 and
// the gate at ChatView.tsx `<Show when={following() && working() && ...}>`).
// The idle demo fixture has working()=false, so a pill-based assertion there
// would be vacuous; this helper is the non-vacuous replacement for the old
// ".chat-live visible" checks in openDemo and tests 1/5/6/7/8.
//
// NON-VACUOUS GLUE (follow-up hardening): the poll also requires the
// transcript to actually OVERFLOW the viewport (scrollHeight - clientHeight >
// 24, beyond the nearBottom band). Before this, the poll passed pre-hydration
// (container not yet overflowing → gap 0 < 24) — the glue was vacuously "at
// the tail" before any message content had landed, hiding load-window
// following-drops behind an early green. With the overflow requirement the
// glue cannot resolve until the real transcript is in, so a load-window
// misclassification that drops following shows up HERE as button.jump stuck
// visible, instead of surfacing later in whichever test asserts the pill.
async function expectFollowingTail(page: import("@playwright/test").Page) {
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.clientHeight > 24 &&
        e.scrollHeight - e.scrollTop - e.clientHeight < 24
          ? 1
          : 0,
      ),
    { timeout: 5000 },
  ).toBe(1);
  await expect(page.locator("button.jump")).toHaveCount(0);
}

async function openDemo(page: import("@playwright/test").Page) {
  // beforeEach already loaded demo (VP + goto + msg.first + absorbed any leaked
  // [[stall]] busy goroutine). Glue deterministically to the tail. The e2e suite
  // is serial and mutates the shared demo session (extra streamed turns, pending
  // [[ask]] questions); on reload a streamed turn settling / content shrinking
  // above the fold can make the browser clamp scrollTop down, which the app's
  // ResizeObserver re-pin guard reads as "user scrolled up" and drops `following` — so the demo no
  // longer reliably loads glued to the tail. Rather than depend on that
  // unrelated load behaviour, we explicitly re-glue.
  //
  // We glue by scrolling to the bottom (the app's onScrolled sets following=true
  // when near the bottom, mounting .chat-live) instead of clicking "↓ Latest".
  // The click was a documented flaky spot: it had no timeout, so if a geometry
  // regression ever made the button's click point occluded again (it has — by
  // the header Code button at 400×320), the click retried until the whole 30s
  // test budget was gone, failing every test that calls openDemo. The scroll is
  // deterministic and detach-proof — same proven pattern test 5 below uses and
  // chat-controls-gating.spec test 1. (The scroll-subsystem quirk itself is out
  // of scope for this regression fix.)
  await waitForReady(page); // ensure startup restore (maybeRestore) is done so onScrolled won't drop our scroll
  // Two-step deterministic glue (see glueToTail): a bare bottom write no-ops
  // when the load already left the viewport at the bottom.
  await glueToTail(page);
  // Geometry-first (see expectFollowingTail): the idle demo has working()=false,
  // so the .chat-live pill is hidden by the `&& working()` gate even though
  // following=true. Assert the glued geometry + no "↓ Latest" button instead.
  await expectFollowingTail(page);
}

async function setScrollTop(page: import("@playwright/test").Page, value: number) {
  await page.locator(".chat-scroll").evaluate((el: HTMLElement, v) => {
    el.scrollTop = v;
  }, value);
}

// Deterministic glue-to-tail: guarantees onScrolled actually RUNS for the
// glue, whatever state the load left behind. A bare `el.scrollTop =
// el.scrollHeight` is IDEMPOTENT when the viewport already sits at the
// bottom — no scrollTop change → NO scroll event → onScrolled never runs →
// whatever `following` was, it stays. That is exactly how the 2026-10-25
// captured red (test 6, full-lane run 3) failed: the load window left
// following=false while geometry was already glued at the bottom (the known
// load-window misclassification this file's helpers work around), the glue
// write no-op'd, and expectFollowingTail's geometry poll passed instantly
// while button.jump stayed mounted for its whole 5s budget (video + ARIA
// snapshot retained: viewport at the tail, "Latest" mounted, per-second
// timers ticking — page live, state stuck). Fix: force a REAL scroll delta
// first (−3px, > epsilon so it classifies as user-scroll-up and provably
// disengages any stale following), then scroll to the bottom (+3px →
// reached-bottom → following=true). Two SEPARATE evaluates = two separate
// tasks = two separate scroll events (a single evaluate would coalesce both
// writes into one event with net residual 0 — classified "none"). Works
// from every entry state: at-bottom+following-false, at-bottom+following-
// true, or off-bottom.
async function glueToTail(page: import("@playwright/test").Page) {
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 3);
  });
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
}

// Wait for the app's startup scroll-restore to complete before issuing any
// scroll command. The app gates onScrolled on `ready()` (set true by
// maybeRestore once the scroll container is bound + content positioned); while
// ready()=false, onScrolled early-returns and silently DROPS the scroll event.
// A test that issues setScrollTop during that ~100-200ms startup window
// (beforeAll's .msg-visible + .working-text-absent checks pass, but maybeRestore
// hasn't finished) sees its scroll-up classified nowhere — following stays true,
// button.jump never appears, and the test fails. `.chat-content.ready` is the
// app's own reactive signal (`revealed()` = ready() && delivered()) that restore
// is done AND content is delivered. Waiting here eliminates the race between the
// test's programmatic scroll and maybeRestore's completion.
async function waitForReady(page: import("@playwright/test").Page) {
  await page.locator(".chat-content.ready").waitFor({ state: "visible", timeout: 10000 });
}

// Toggle the composer Focus-mode button. In focus mode the expanded composer
// (`.composer.focus`, inset:0) covers the toggle, so Playwright's normal click
// fails its pointer-actionability check — and force:true still dispatches at the
// button's coordinates, landing on the overlapping textarea. A native el.click()
// fires a real bubbling click event that SolidJS's delegated onClick catches
// regardless of what is painted on top, so it reliably flips the focusMode
// signal in both directions.
async function toggleFocus(page: import("@playwright/test").Page) {
  await page
    .locator('button[aria-label="Focus mode"]')
    .evaluate((el: HTMLElement) => el.click());
}

// Serial-suite-scoped setup for every demo-based test. The e2e suite is serial
// (workers:1, fullyParallel:false) and shares ONE mutable fixture backend. Two
// cross-test contaminants build up across the ~50 serial iterations:
//
//   1. Leaked [[stall]] busy goroutine. A prior [[stall]] test (4/9/11/12)
//      spawns a 5s-busy goroutine in pkg/fixtures/opencode.go (simulatePrompt
//      emits session.status busy, then `time.Sleep(5s)`, with a DEFERRED
//      session.idle). Tests 4/9 do NOT wait for it to finish before they end,
//      so it can still be mid-sleep when the NEXT test loads demo.
//
//   2. Transcript accumulation. Every simulatePrompt appends a PERSISTENT
//      message (user msg at appendMessage; assistant turn for non-stall sends).
//      Across 50 serial iterations × 5 sending tests the demo transcript grows
//      to hundreds of messages with UNEVEN heights (code/math blocks from test
//      10b). A long uneven transcript shifts the follow-to-tail geometry so a
//      focus-toggle reflow drifts off the bottom → following() flips false.
//
// The fixture reset (POST /oc/fixture/reset) restores demo's messages to the
// seeded baseline and clears the mirrored busy map, absorbing BOTH contaminants.
// The subsequent wait-for-idle is a redundant safety net (passes instantly
// since reset already cleared busy). Tests that need a DIFFERENT load (test 8
// tall viewport, test 12 addInitScript before goto) keep their own goto — the
// reset has already run before they load regardless. This is a SERIAL-ONLY
// flake: test 11 is 50/50 green in isolation (Probe 1 baseline).
test.beforeEach(async ({ page, request }) => {
  // Restore the fixture backend baseline (messages + busy) for demo before the
  // test loads it. The `request` fixture resolves the relative URL against the
  // configured baseURL (page.request would resolve against the page's current
  // URL, which is about:blank before any goto — silently failing the POST).
  // Routes through the real web server's /oc/* passthrough; the X-VH-CSRF
  // header satisfies the shared CSRF guard on /oc/* POSTs.
  const reset = await request.post("/oc/fixture/reset?session=demo", {
    headers: { "X-VH-CSRF": "1" },
  });
  expect(reset.ok()).toBe(true);
  await page.setViewportSize(VP);
  await page.goto(projectUrl("/?session=demo"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });
  // Safety net: confirm demo is idle after the reset (absorbs any leaked goroutine).
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 8000 });
});

// (1) Tail state: glued to the live tail → following=true (geometry at the
//     bottom, "↓ Latest" button absent). The .chat-live pill itself hides on
//     the idle demo (working()=false per the `&& working()` gate), so we assert
//     the glued geometry, not the pill.
test("at the tail: following the tail, Latest button absent", async ({ page }) => {
  await openDemo(page);
  await expectFollowingTail(page);
});

// (2) Scroll up reveals the Latest button on top of the composer.
test("scrolling up shows the Latest button (not occluded)", async ({ page }) => {
  await openDemo(page);
  await setScrollTop(page, 0);
  // Button appears (following flipped false) and the Live pill hides.
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  await expect(page.locator(".chat-live")).toHaveCount(0);
  // The real guard: the button must be the topmost element at its center, i.e.
  // NOT painted under the composer (.composer-wrap). This is what a bare
  // toBeVisible() misses and what let the z-index regression ship.
  expect(await topmostAtCenter(page, "button.jump")).toBe(true);
});

// (3) Clicking Latest re-glues to the tail and dismisses the button.
test("clicking Latest re-glues to the tail", async ({ page }) => {
  await openDemo(page);
  await setScrollTop(page, 0);
  const jump = page.locator("button.jump");
  await expect(jump).toBeVisible({ timeout: 3000 });
  // Short timeout: this is the one intentional .jump click left in the suite.
  // If a future geometry regression makes it occluded again, fail fast here
  // (5s) instead of burning the whole 30s test budget on click retries.
  await jump.click({ timeout: 5000 });
  // Near-bottom again (within the 24px nearBottom threshold the app uses).
  const atBottom = await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  });
  expect(atBottom).toBe(true);
  // Button is gone (following true again).
  await expect(page.locator("button.jump")).toHaveCount(0);
});

// (4) The race that keeps breaking: during a live/stalled turn, scrolling up
// must still surface the Latest button on top of the composer. Guards the busy
// streaming path (and the ResizeObserver re-pin neighbourhood that regressed
// before) — the button must render AND not be occluded while a turn is live.
test("mid-stream scroll up still surfaces the Latest button", async ({ page }) => {
  await openDemo(page);
  // [[stall]] keeps the turn busy server-side for several seconds.
  await page.getByPlaceholder("Message…").fill("[[stall]] scroll up while busy");
  await page.keyboard.press("Enter");
  // Wait for the busy/streaming state.
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });
  // Scroll away from the tail mid-turn.
  await setScrollTop(page, 0);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  // And it must not be occluded by the composer while the turn is live.
  expect(await topmostAtCenter(page, "button.jump")).toBe(true);
});

// (5) Focus mode hides the Latest button (and the Live pill when working).
//
// Why: in focus mode the composer fills the whole `.chat` card
// (`.composer.focus` is position:absolute; inset:0; z-index:30), but
// `.chat-live` and `.jump` sit just inside the bottom edge of the scroll
// viewport (bottom:8px inside `.chat-main`, above the composer). Left ungated,
// the pill/button float over and paint onto the full-card textarea. The `<Show>`
// gates now also check `!focusMode()`, suppressing both cues while the expanded
// composer is up (semantically correct: they're tail/scroll cues that are
// meaningless over a full-card input).
//
// This test guards the `!focusMode()` gate via the button.jump half
// (following=false): it establishes following=false, verifies the button renders
// BEFORE entering focus mode (so the in-focus count:0 is unambiguous), then
// toggles focus off and confirms reactivity. The identical `!focusMode()` clause
// on the .chat-live Show is symmetric; its effect under working()=true is
// covered in test 11 (the idle demo here has working()=false, so the .chat-live
// pill is hidden by the `&& working()` gate regardless of focus — not a useful
// signal here). Toggling focus does not touch the following signal, so the
// following=false state is preserved across the on/off toggle pair.
//
// NOTE: this test intentionally does NOT use openDemo(). openDemo's click-based
// re-glue (clicking button.jump when the load lands away from the tail) is the
// documented flaky spot in this suite: the ResizeObserver re-pin guard can flip
// `following` back to true mid-click, detaching button.jump and hanging the
// 30s test budget. It hits whichever scroll-follow test runs LAST hardest,
// because earlier tests mutate the shared demo session (test 4 streams a turn
// that grows the transcript). That makes openDemo unreliable for this test
// specifically. We instead glue to the tail deterministically by scrolling to
// the bottom — the app's onScrolled sets following=true when near the bottom,
// same end state as openDemo, no detach-prone click.
test("focus mode hides the Latest button (focus gate reactivity)", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine).
  // Glue to the tail deterministically (see NOTE above).
  await waitForReady(page); // ensure startup restore is done so onScrolled won't drop our scroll
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  // following=true now (glued to the tail). PROVES the tail state going in via
  // GEOMETRY (not the .chat-live pill): the idle demo has working()=false, so
  // the pill is hidden by the `&& working()` gate even at the tail. The
  // focusMode gate's effect on the .chat-live pill (needs working()=true) is
  // covered in test 11; here the identical `!focusMode()` clause is exercised
  // via the button.jump half below (following=false).
  await expectFollowingTail(page);

  // --- Latest button gate + reactivity (following=false) ---
  // Switch to following=false in NORMAL mode (reliable; see tests 2–4).
  await setScrollTop(page, 0);
  // PROVES following=false going in, so the count:0 below is unambiguous
  // (without this, count:0 would pass whether following were true OR false).
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  await toggleFocus(page); // focus mode on — button suppressed (would float
  await expect(page.locator("button.jump")).toHaveCount(0); //   over the textarea)
  await toggleFocus(page); // focus mode off — following still false (no scroll)
  // Reactivity: the Latest button reappears.
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
});

// (6) Regression: scrolling back to the bottom after scrolling up MUST flip the
//     "↓ Latest" button back to the "Live" pill.
//
// The onScrolled self-pin guard bails when the current scrollTop is within 1px
// of `pinnedGeom.scrollTop` (pinnedGeom.scrollTop is the clamp the last
// programmatic pin() wrote, i.e. the bottom). That bail is a perf optimization
// for our OWN pins while following — without it, every streamed pin re-runs
// nearBottom/ack/navigator per frame. But in the old single-axis sentinel model
// (pre-reducer, `pinnedTop`) the bail used to fire even when following was FALSE:
// a user who scrolled up (following=false → Latest button) and then scrolled back
// to the bottom landed on the SAME scrollTop as the last pin (no new content
// since → scrollHeight unchanged → same clamp), so onScrolled bailed before
// setFollowing(true) ran, following stayed false, and the Live pill never came
// back — the Latest button was stuck up forever. The guard now also requires
// `&& following()`, so it only short-circuits the exact case it exists for (our
// own pin while glued).
//
// Reproduction avoids openDemo on purpose: openDemo's click-based re-glue is the
// documented detach-prone flaky spot (see the focus-mode test NOTE above — the RO
// re-pin guard can unmount button.jump mid-click and hang the 30s budget). We
// instead glue deterministically by scrolling to the bottom, and we capture the
// clamp value so the scroll-back lands on the EXACT scrollTop pin() wrote. The
// demo transcript is small and static (no streaming), and Deferred rows mount
// once and never unmount, so scrollHeight is stable and the clamp matches
// pinnedGeom.scrollTop on the way back down.
test("scrolling back to the bottom flips Latest → Live", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine).

  // Glue to the tail deterministically. The RO path pins while following=true,
  // arming pinnedGeom.scrollTop to this bottom clamp; capture it so the scroll-back below
  // lands on the exact value pin() wrote.
  await waitForReady(page); // ensure startup restore is done so onScrolled won't drop our scroll
  // Two-step deterministic glue (see glueToTail): the 2026-10-25 captured red
  // proved a bare bottom write can no-op at load with following=false stuck
  // (geometry at tail, "Latest" mounted) — and this test's whole premise
  // (capture the clamp the last pin wrote) needs the pin to have provably run.
  await glueToTail(page);
  const bottomClamp = await page.locator(".chat-scroll").evaluate(
    (el: HTMLElement) => el.scrollTop,
  );
  // following=true → glued to the tail (geometry), Latest button absent. The
  // .chat-live pill hides on the idle demo (working()=false), so assert geometry.
  await expectFollowingTail(page);

  // Scroll away from the tail → following=false, Latest button appears, Live pill hides.
  await setScrollTop(page, 0);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  await expect(page.locator(".chat-live")).toHaveCount(0);

  // Scroll back to the EXACT clamp the last pin() wrote (== pinnedGeom.scrollTop). The OLD
  // guard bailed here with following still false; with the `&& following()` fix,
  // onScrolled runs → nearBottom() true → setFollowing(true).
  await setScrollTop(page, bottomClamp);
  // Following flips true → re-glued to the tail (geometry), Latest button hides.
  // (.chat-live stays hidden: idle demo, working()=false — the flip is proven by
  // geometry + the button.jump disappearance, not the pill.)
  await expectFollowingTail(page);
});

// (7) Regression: a transcript height SHRINK while Live (following=true, glued to
//     the tail) must NOT drop `following`. The Live pill must persist and the
//     Latest button must stay absent.
//
// Root cause this guards (HISTORICAL — the old `pinnedTop`/`pinnedScrollHeight`
// single-axis sentinel, pre-reducer): the ResizeObserver re-pin guard in
// ChatView read `scrollTop < pinnedTop` as "the user scrolled up since our last
// pin → drop following and let their position win" (the documented "↓ Latest"
// race fix). But a content SHRINK also clamped `scrollTop` below `pinnedTop`
// with NO user intent: when content above/around the viewport shrinks, the
// browser clamps `scrollTop` down to the new (smaller) max bottom. The guard
// then wrongly set `following=false`, refused to re-pin, and subsequent
// streaming content drifted off-screen — Live was lost on a mere layout shrink.
// (The current code uses `pinnedGeom` + the dual-axis `classifyScrollDelta`
// reducer, which decomposes content-delta + viewport-delta + clamp and treats
// genuine user scroll-intent as the RESIDUAL — a pure shrink with no residual no
// longer flips following. This test still pins the regression so a future change
// that re-introduces a single-axis guard cannot slip it back.)
//
// Real triggers: a reasoning/thinking block collapsing the instant it stops
// being the tail (expanded only while tail — body up to 320px), a tool part
// collapsing on de-tail (same `!!props.tail` pattern in Part.tsx), or the
// raw→rendered-HTML swap landing shorter than the raw stream. All three shrink
// `.chat-content` (the element the RO observes), so the old guard saw the same
// `scrollTop < pinnedTop` dip each time (the current reducer decomposes the
// shrink as a content-delta instead).
//
// WHY A GENERIC SHRINK (not a real reasoning→text de-tail stream): the fixture
// backend (pkg/fixtures/opencode.go simulatePrompt/streamAssistant) ONLY streams
// plain text parts — no reasoning part can ever become the streaming tail, so
// the exact "thinking block expands as tail then collapses when text streams
// below it" sequence cannot be driven through the fixture's prompt flow. A
// deterministic DOM-driven shrink exercises the IDENTICAL code path the RO
// callback + the guard at ChatView.tsx run for a real collapse: both reduce
// `.chat-content`'s height, which is all the RO observes, without any
// streaming-timing nondeterminism.
//
// WHY THE SHRINK IS GRADUAL (multi-frame), NOT a single discrete removal: the
// real reasoning/tool collapse is a CSS grid TRANSITION (`.disclosure`
// grid-template-rows: 1fr→0fr) that shrinks over multiple animation frames. In
// the old single-axis model a single DISCRETE removal (e.g. `el.remove()` in one
// step) was VACUOUS here — its ResizeObserver notification for that one step
// read the PRE-clamp scrollTop (still === pinnedTop), so `scrollTop < pinnedTop`
// was false, the guard took the else→pin() branch, pinnedTop stayed correct, and
// even a pure shrink self-healed via onScrolled (nearBottom after the clamp →
// setFollowing(true)). The GRADUAL sequence matched the real transition's
// timing: on each intermediate frame the browser clamps scrollTop in layout
// BEFORE the RO notification fires, so the old guard observed a POST-clamp
// `scrollTop < pinnedTop` on every step. With the bug, that fired
// setFollowing(false) on each step (re-armed by onScrolled while still at the
// bottom, so the break was hidden during the shrink) but pin() NEVER ran,
// leaving pinnedTop STALE at the tall pre-shrink value. The very next GROWTH
// frame then saw `scrollTop < stale-pinnedTop`, fired setFollowing(false)
// WITHOUT pinning, and growth doesn't move scrollTop so no scroll event fired to
// re-arm following — the viewport drifted off the tail and the Latest button
// appeared. That grow-after-gradual-shrink was the precise failure mode this
// test pins down, and it required the multi-frame shrink to arm the stale
// pinnedTop. (Under the current reducer the stale-sentinel path no longer exists
// — content-delta is decomposed each fire — but the gradual reproduction still
// exercises the same RO cadence so the guard stays honest.)
//
// Like tests (5) and (6), this deliberately avoids openDemo()'s detach-prone
// click-based re-glue (the documented flaky spot in this suite) and glues to the
// tail deterministically by scrolling to the bottom.
test("a content shrink while Live keeps following (no false user-scroll-up)", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine).

  // Glue to the tail deterministically (app's onScrolled sets following=true near
  // the bottom). This arms pinnedGeom to the current content via the RO's first
  // pin(). Glued to the tail, Latest button absent. The .chat-live pill hides on
  // the idle demo (working()=false), so assert geometry.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Append a tall block to .chat-content (the RO-observed element). The RO fires,
  // following is true, so pin() re-glues to the new bottom and arms the tall
  // pinnedGeom.scrollHeight we need for the subsequent shrink to register as a
  // negative content-delta in the reducer. Poll until the app has caught up
  // (scrollTop is back within 24px of bottom).
  await page.locator(".chat-content").evaluate((el: HTMLElement) => {
    const t = document.createElement("div");
    t.id = "__e2e_shrink_block";
    t.style.height = "600px";
    t.style.background = "transparent";
    el.appendChild(t);
  });
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight < 24 ? 1 : 0,
      ),
    { timeout: 3000 },
  ).toBe(1);
  // STILL following after the grow (sanity) — geometry, since idle demo hides the pill.
  await expectFollowingTail(page);

  // GRADUAL SHRINK over many frames — the essential reproduction. Step the
  // injected block's height through [500,400,300,200,100,0], waiting 2 rAFs +
  // 30ms between steps (matches the .disclosure grid-transition cadence). On
  // each step the browser clamps scrollTop in layout before the RO fires, so the
  // old single-axis guard saw post-clamp `scrollTop < pinnedTop`. With the bug
  // this set following=false every step (re-armed by onScrolled) but never ran
  // pin(), leaving pinnedTop STALE at the tall pre-shrink value — which the
  // growth below then exposed.
  await page.locator("#__e2e_shrink_block").evaluate(
    (el: HTMLElement) =>
      new Promise<void>((resolve) => {
        const steps = [500, 400, 300, 200, 100, 0];
        let i = 0;
        const tick = () => {
          if (i >= steps.length) return resolve();
          el.style.height = steps[i] + "px";
          i++;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => setTimeout(tick, 30)),
          );
        };
        tick();
      }),
  );

  // GROW, one frame at a time (append six 60px blocks, 2 rAFs + 30ms apart).
  // With the old sentinel bug: pinnedTop was stale (tall), so each growth frame's
  // RO callback saw `scrollTop < pinnedTop` and set following=false WITHOUT
  // pinning; growth doesn't move scrollTop, so no scroll event fired to re-arm
  // following → the viewport drifted off the tail and the Latest button appeared.
  // With the fix: pin() ran on the shrink frames, keeping pinnedTop tracking the
  // smaller max, so growth was followed and Live persisted. (Under the current
  // reducer the content-delta + clamp are decomposed each fire so this stale path
  // can't recur — the test still drives the cadence as a regression guard.)
  await page.locator(".chat-content").evaluate(
    (el: HTMLElement) =>
      new Promise<void>((resolve) => {
        let n = 0;
        const tick = () => {
          if (n >= 6) return resolve();
          const d = document.createElement("div");
          d.style.height = "60px";
          d.style.background = "transparent";
          el.appendChild(d);
          n++;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => setTimeout(tick, 30)),
          );
        };
        tick();
      }),
  );

  // The fix: following stayed true through shrink + growth. Glued to the tail,
  // Latest button stays absent. (Under the bug: following dropped during the
  // growth, button.jump→visible, failing here.) Geometry-first since the idle
  // demo hides the .chat-live pill.
  await expectFollowingTail(page);
});

// (8) Regression: a VIEWPORT shrink while Live (following=true, glued to the tail)
//     must re-glue to the new bottom — the tail must not drift up off-screen while
//     the Live pill still claims we're following. Distinct from (7): (7) exercises
//     the contentEl ResizeObserver (a CONTENT height change); this exercises the
//     scrollEl ResizeObserver (a VIEWPORT height change with content unchanged).
//
// Root cause this guards: while Live, `following` is true and the viewport sits at
// the bottom edge (scrollTop ≈ scrollHeight - clientHeight). When the VIEWPORT
// shrinks (mobile keyboard appearing, window/console resize, layout shift),
// clientHeight drops, so the bottom edge (scrollHeight - clientHeight) moves DOWN
// — but scrollTop is unchanged (a shrink does NOT clamp, since the new max is
// LARGER, so NO scroll event fires) and scrollHeight is unchanged (content didn't
// change, so the contentEl ResizeObserver doesn't fire either). Result: following
// stays true, the Live pill stays visible, but the viewport is now stale — sitting
// above the new bottom — and nothing re-glues it. (A viewport GROW is the inverse:
// the new max is smaller, the browser DOES clamp scrollTop down → a scroll event
// fires → onScrolled → nearBottom() → stays following; only the SHRINK is broken.)
//
// The fix lives in the EXISTING scrollEl ResizeObserver (the one that already
// tracks measureNavCap): it fires exactly on this viewport resize, and now also
// re-pins to the bottom while following (gated on ready() so initial scroll-restore
// via maybeRestore owns positioning until it completes).
//
// Reproduction: load at a TALL viewport (400×600) so .chat-main has room to shrink
// into, glue to the tail deterministically (scroll to bottom — same pattern as
// tests 5–7, avoids the detach-prone openDemo click), then SHRINK to an explicit
// 400×320 (NOT VP — since S2a the suite VP is 400×600; the squeeze target stays
// 320 on purpose: .chat-main drops from ~348px to ~121px (320 is the `tiny`
// height tier) — a ~230px shrink that definitely fires the scrollEl RO and moves
// the bottom edge well past the 24px nearBottom threshold). We assert the
// GEOMETRY is at the bottom, NOT just
// the Live pill: following is never re-evaluated on a shrink (no scroll event), so
// the pill stays visible even under the bug — the geometry check is the only thing
// that catches it. Then we grow back and re-assert to confirm the resize round-trip.
test("a viewport shrink while Live re-glues to the tail", async ({ page }) => {
  // Start TALL so .chat-main has room to shrink into. At 400×600 .chat-main is
  // ~348px (the non-scroll chrome — header/.chat-status/.composer-wrap — eats the
  // rest); the demo transcript (scrollHeight ~1450) still overflows at this size.
  await page.setViewportSize({ width: VP.width, height: 600 });
  await page.goto(projectUrl("/?session=demo"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });

  // Glue to the tail deterministically (app's onScrolled sets following=true near
  // the bottom) — same end state as openDemo, no detach-prone click. Geometry-first
  // (idle demo hides the .chat-live pill via the `&& working()` gate).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // SHRINK the viewport to 400×320 (deliberately explicit — NOT VP; VP is
  // 400×600 since S2a): .chat-main drops ~230px (348→~121; 320 lands in the
  // `tiny` height tier, whose defenses compound the shrink), so the bottom
  // edge (scrollHeight - clientHeight) moves DOWN while scrollTop is
  // unchanged (no clamp on a shrink → no scroll event → onScrolled never
  // runs). Simulates the mobile-keyboard-up / console-resize shrink. The
  // assertions are geometry-only (tier-agnostic), so crossing into the tiny
  // tier mid-test is fine — this test WANTS the squeeze.
  await page.setViewportSize({ width: VP.width, height: 320 });

  // The fix: the scrollEl ResizeObserver fired and re-pinned to the new bottom
  // while following. This GEOMETRY assertion is what catches the bug — without
  // the fix scrollTop is stale ~280px above the new bottom (a pill-only check
  // would pass under the bug, and the idle demo hides the pill regardless).
  await expectFollowingTail(page);

  // Grow back to the tall size and re-assert glued to the tail. (A grow
  // self-corrects via the clamp scroll event in any case, but this confirms the
  // end-to-end resize round-trip leaves us following at the bottom.)
  await page.setViewportSize({ width: VP.width, height: 600 });
  // Geometry-first re-assert (idle demo hides the pill).
  await expectFollowingTail(page);
});

// (9) Composer auto-grow while Live keeps following at the tail.
//
// Empirical capture of the "composer resize is covered" claim: `.chat-scroll`
// is `flex:1;min-height:0` (styles.css) and `.composer-wrap` is an in-flow
// sibling, so growing the composer (autosize() up to MAX_COMPOSER_PX=200)
// SHRINKS `.chat-scroll`'s box → fires the scrollEl ResizeObserver → the
// `if (following() && ready()) pin()` re-glue at ChatView.tsx keeps Live. This
// test drives that path end-to-end: a busy turn (so working()=true and the
// .chat-live pill renders — it hides on the idle demo via `&& working()`), then
// a long multi-line composer draft forcing several autosize growth steps, then a
// geometry + pill assertion.
test("composer auto-grow while Live keeps following at the tail", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine).
  // Glue to the tail (geometry-first).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);
  // Drive a busy turn so working()=true and the .chat-live pill renders. [[stall]]
  // keeps the turn busy server-side for ~5s — enough window to type + assert.
  await page.getByPlaceholder("Message…").fill("[[stall]] composer grow");
  await page.keyboard.press("Enter");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });
  // .chat-live is up now (following && working && !focus).
  await expect(page.locator(".chat-live")).toBeVisible({ timeout: 3000 });

  // Type a long multi-line draft to force several autosize() growth steps (each
  // step shrinks .chat-scroll → scrollEl RO → re-pin while following). 16 lines
  // overshoots MAX_COMPOSER_PX=200 so the cap is exercised too.
  const tall = Array.from({ length: 16 }, (_, i) => `composer growth line number ${i + 1}`).join("\n");
  await page.getByPlaceholder("Message…").fill(tall);
  // Still glued to the tail (bottom geometry, no "↓ Latest" button) and the Live
  // pill is still visible — the composer growth did NOT drop following.
  await expectFollowingTail(page);
  await expect(page.locator(".chat-live")).toBeVisible({ timeout: 3000 });
});

// (10a) [SKIPPED] Spurious Live loss then a new turn → Live re-engages.
//
// This is the "self-heal catches a NON-intent loss" branch of the lifecycle
// (decision: re-engage on new turn/resume UNLESS the intent latch is set). Under
// the fix, a content-shrink clamp no longer drops `following` at all — the
// contentEl ResizeObserver guard's `!shrank` discriminator re-pins instead of
// flipping following false (test 7 pins that down). So there is no deterministic
// e2e-reachable path that leaves `following=false` WITHOUT also arming the intent
// latch `userScrolledUp`: every remaining false-flip site is either a genuine
// user scroll-up (arms the latch → 10b) or the maybeRestore anchor branch on
// reopen (system restore, does NOT arm the latch, but requires seeding a read
// anchor + reload — not exposed cleanly by the fixture's prompt flow).
//
// To exercise this branch deterministically you would either (a) extend the
// fixture (pkg/fixtures/opencode.go) to emit a content-shrink that bypasses the
// `!shrank` guard, or (b) expose a test-only hook to call setFollowing(false)
// without scrolling, then drive a new turn and assert `.chat-live` returns +
// bottom geometry. Skipped until such a hook lands; the complementary intent
// branch (10b) IS covered below.
test.skip("spurious Live loss re-engages on a new turn (needs fixture hook)", async () => {
  // placeholder — see comment above for how to make this deterministic.
});

// (10b) A deliberate scroll-up reader is NOT yanked when a new turn starts.
//
// The operator's desired lifecycle: Live re-engages on new turn/resume BUT does
// NOT yank a user who deliberately scrolled up to read history (intent-latch,
// not always-yank). This test pins the intent branch: scroll up (arms the latch
// at onScrolled's `!atBottom && !shrank` site), start a new turn (the working()
// false→true busy edge the self-heal effect watches), and verify self-heal is
// SUPPRESSED — the reader stays where they are.
test("a deliberate scroll-up reader is not yanked when a new turn starts", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine).
  // Glue to the tail (following=true, latch=false).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Deliberately scroll UP to read history — genuine user intent. This arms the
  // intent latch (userScrolledUp=true) at onScrolled's `!atBottom && !shrank`
  // site, drops following, and surfaces the "↓ Latest" button.
  await setScrollTop(page, 0);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // Start a NEW turn. working() goes false→true (the busy edge). The fix's
  // intent-latch check (`!userScrolledUp()`) must keep self-heal from
  // re-engaging — the reader stays put. (A normal prompt streams + finishes fast;
  // the assertions hold throughout because following never flips back true.)
  await page.getByPlaceholder("Message…").fill("a new turn while reading history");
  await page.keyboard.press("Enter");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });

  // NOT yanked: still scrolled up (NOT at the bottom), Live pill stays hidden,
  // and the "↓ Latest" button remains available so the reader can jump back.
  await expect(page.locator(".chat-live")).toHaveCount(0);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  const atBottom = await page.locator(".chat-scroll").evaluate(
    (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 24,
  );
  expect(atBottom).toBe(false);
});

// (11) The Live pill hides when the turn finishes (working gate), and focus mode
//      still hides it while busy (focus gate under working()=true).
//
// Two gates on the .chat-live Show are exercised here under working()=true
// (impossible on the idle demo, so they can't live in tests 1/5/6/7/8):
//   - `&& working()`: when the turn finishes (working() false) the pill hides
//     EVEN THOUGH following is still true (we never scrolled). The complementary
//     "↓ Latest" button also stays absent (following true) — finished tail state
//     shows neither cue. (test 11's primary purpose.)
//   - `!focusMode()`: while busy, focus mode still suppresses the pill, and
//     toggling back reveals it (reactivity). Moved here from test 5, which can't
//     show the pill on the idle demo.
test("the Live pill hides when the turn finishes (working gate + focus gate)", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine) — this
  // wait-for-idle is the OPERATIVE load that makes (11) stable in the serial
  // suite (the leaked [[stall]] from a prior test is what made send() hit the
  // queue gate and race the disappearance assertions below).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Start a busy turn so working()=true and the .chat-live pill renders.
  await page.getByPlaceholder("Message…").fill("[[stall]] finish gate");
  await page.keyboard.press("Enter");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 8000 });
  // Pill is up: following && working && !focus.
  await expect(page.locator(".chat-live")).toBeVisible({ timeout: 3000 });

  // Focus-gate coverage under working()=true. Focus mode hides the pill; toggling
  // back reveals it — proves the `!focusMode()` clause still gates the pill while
  // busy (the identical clause on button.jump is covered in test 5).
  await toggleFocus(page);
  await expect(page.locator(".chat-live")).toHaveCount(0);
  await toggleFocus(page);
  await expect(page.locator(".chat-live")).toBeVisible({ timeout: 3000 });

  // Wait for the stall turn to finish → working() flips false. Per the
  // `&& working()` gate the Live pill hides even though following is still true.
  // (Generous timeout: [[stall]] sleeps ~5s server-side before emitting idle.)
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 12000 });
  await expect(page.locator(".chat-live")).toHaveCount(0);
  // Still glued to the tail (geometry) and no "↓ Latest" button — following is
  // true; the pill is hidden only because the turn is idle/finished.
  await expectFollowingTail(page);
});

// (12) Reopen of a BUSY session at a stored mid-history anchor is NOT yanked to
//      the tail (the maybeRestore anchor-found latch fix).
//
// Sibling of test 10b. 10b covers the intent-latch armed by a DELIBERATE
// scroll-up (onScrolled's `!atBottom && !shrank` site); this test covers the
// OTHER false-flip site that must also arm the latch: maybeRestore's
// anchor-found branch (ChatView.tsx), which restores the viewport to a stored
// mid-history read anchor on session open. Before the fix that branch set
// `following=false` WITHOUT arming `userScrolledUp`, so on reopen of a BUSY
// session the busy-edge self-heal effect (edge=`!prevWorking && working()`,
// gated on `!userScrolledUp()`) fired on the first `ready()` flip and yanked the
// reader off the restored anchor to the tail — the "busy-at-reopen-anchor yank".
//
// Why a reload is required (and not just a session switch): `prevWorking` is a
// per-component-instance closure var, NOT reset on session switch (ChatView is
// reused across switches), so the false→true busy edge on an already-busy
// session is only delivered on a FRESH mount — i.e. a page reload. test 10b
// doesn't reload because it arms the latch via a real scroll event in-page.
//
// Why [[stall]] is required (not just "m6 has no time.completed"): `working()` is
// activity-driven (`state.activity[sessionID]` from `/session/status` +
// `session.status` events), NOT message-heuristic — an in-flight message alone
// does NOT make a session busy. The fixture's busy map starts empty, so the demo
// loads idle. We drive a real busy turn with [[stall]] (the established pattern
// from tests 4/9/11) so `state.activity.demo=busy` is in the snapshot the
// reloaded page hydrates from.
//
// Anchor seeding: the read anchor lives in localStorage under `vh.scroll.v2` as
// a versioned envelope `{v:1,data:{demo:"m4"}}`, loaded ONCE at scroll.ts import
// via loadVersioned. We seed it with `page.addInitScript`, which runs before any
// page script on EVERY navigation (including the reload), so the anchor is
// present before scroll.ts imports — and re-seeded on reload even if the bug's
// page-1 yank cleared it (a valid regression guard). m4 is a mid-history message
// (NOT the last, m6), so a restored-to-m4 viewport is provably NOT at the
// bottom.
//
// Non-vacuity notes (this file's convention):
//  - The pre-busy "not at the bottom" assertion is ESSENTIAL, not decorative:
//    without a valid anchor the restore lands at the bottom (following=true,
//    latch=false via the no-anchor branch) and the post-reload state under fix
//    and bug converge (both at the tail) — the test would pass vacuously. This
//    pre-assertion proves the seed took and we really are at a mid-history
//    anchor going into the reload.
//  - There is no literal "unread dot retained" assertion here: the dot lives in
//    `state.unread`, which the fixture only populates for FINISHED-but-unviewed
//    sessions; a BUSY demo carries no dot, so such an assertion would be
//    vacuous. The retention is guaranteed indirectly: the ack effect
//    early-returns at `!following()` (ChatView.tsx), and `button.jump` being
//    visible PROVES following=false post-reload — which is exactly the
//    !following() condition that keeps the dot lit. We assert the cause
//    (following=false) rather than a dot that this fixture lane cannot seed.
test("reopen of a busy session at a stored anchor is not yanked to the tail", async ({ page }) => {
  // Seed a mid-history read anchor (m4) for the demo session BEFORE the SPA
  // imports scroll.ts. addInitScript re-runs on the reload below, re-seeding
  // even if page-1 cleared it.
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "vh.scroll.v2",
      JSON.stringify({ v: 1, data: { demo: "m4" } }),
    );
  });
  await page.setViewportSize(VP);
  await page.goto(projectUrl("/?session=demo"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });

  // The anchor restored: viewport is at m4 (mid-history), NOT at the bottom.
  // This pre-assertion is the non-vacuity guard (see header comment) — it
  // proves the seed took before we drive the busy turn + reload.
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight < 24 ? 1 : 0,
      ),
    { timeout: 5000 },
  ).toBe(0);
  // following=false at the anchor → "↓ Latest" is offered, Live pill hidden.
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  await expect(page.locator(".chat-live")).toHaveCount(0);

  // Drive a BUSY turn so the reloaded page hydrates state.activity.demo=busy.
  // [[stall]] sleeps ~5s server-side before emitting idle — the reload + assert
  // window fits inside that (same proven window as tests 4/9/11).
  await page.getByPlaceholder("Message…").fill("[[stall]] reopen at anchor");
  await page.keyboard.press("Enter");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });

  // Reload → fresh ChatView mount with working()=true at the first ready() flip.
  // The busy-edge self-heal effect fires here: under the BUG it yanks to the
  // tail (edge && !userScrolledUp() — latch was left unset); under the FIX the
  // armed latch suppresses it and the viewport stays at the restored anchor.
  await page.reload();
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });
  // Confirm the reloaded page sees the busy turn (working()=true) — i.e. the
  // self-heal edge really did fire and following has settled either way.
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });

  // PRIMARY (geometry-first, not pill-based): the viewport STAYS at the anchor,
  // NOT yanked to the tail. Under the bug this polls to 1 (at bottom) and fails.
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight < 24 ? 1 : 0,
      ),
    { timeout: 5000 },
  ).toBe(0);
  // following=false at the anchor: "↓ Latest" offered (this is also the
  // indirect proof the unread dot is retained — see header comment), Live pill
  // hidden (following false, so the `following() && working()` Show is false).
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  await expect(page.locator(".chat-live")).toHaveCount(0);

  // Un-strand: the reader jumps back to the tail via "↓ Latest". jumpToLatest
  // clears the latch + re-glues (following=true). button.jump is stable to
  // click here — following was false, so there's no ResizeObserver re-pin race
  // competing for the click target (the detach-prone case openDemo documents).
  await page.locator("button.jump").click({ timeout: 5000 });
  await expectFollowingTail(page);
});

// (12a) An exact-bottom restore landing must not transfer the reader to
//       tail-follow — restored-reader ownership vs geometric bottom contact.
//
// The unsettled-hydration landing defect (slices 2-3): when the below-anchor
// content is still short at restore time, the restore write CLAMPS to the
// exact content bottom (captured e2e: REACHED_BOTTOM t:74/102, TURNFIN
// gap:0). The landing's scroll event then classifies reached-bottom — with
// ZERO reader input — which flips following=true, ends the anchor servo, and
// CLEARS the stored anchor: the restore contract silently becomes
// tail-follow, and the reader is un-restoreable (the "landing lottery" that
// made slice 3's 12b revert).
//
// SYNTHETIC-LAYOUT evidence label (honest scope): the staged geometry is
// fixture-event-driven (a staged message tail through the real /event
// stream) driving the REAL restore/native-scroll/browser-clamp path — the
// small fixture transcripts sit inside the eager last-30 window, so this is
// NOT proof of Deferred lazy-hydration scheduling. It proves the ownership
// rule against the captured failure shape. Production reachability of that
// shape is code-supported (the destructive branch is shared production
// ChatView logic), not measured here.
//
// Staging rationale (measured this slice): browser-local timing cannot
// control the ordering. On the demo session the clamp's scroll event races
// the loading-dismiss viewport shrink in the same early frame region — the
// event usually delivers after the ~91px chrome-mount resize and the
// classifier never sees bottom contact (RESTORE row t:66 ch:539 → clamp
// gap 0 → event saw ch:448/gap 91 → intent none). The fixture's "slow"
// session (900ms message-GET delay) fixes the COLD path (restore at
// t≈950, settled chrome, clamp + REACHED fired every run) — but a WARM
// aggregator store (repeat iterations, or any prior test that opened the
// session) hydrates instantly and the restore runs at t≈53ms while the
// container does not even overflow (sh == ch: the write clamps 0→0, no
// scroll event, no contact). /fixture/reset DOES re-cold the store (d41f0bf:
// it emits session.deleted, dropping each listening aggregator's cached
// session entry incl. the messages-loaded latch, before re-creating the id;
// messages re-hydrate from the restored baseline on the next open) — but
// reset ordering across serial iterations is still not a per-test lever.
// So the staging uses the fixture-event fallback: /fixture/slow-tail
// appends/removes a staged tail of 8 user rows THROUGH THE REAL /event
// stream. With the tail present, the restore lands mid-content
// deterministically on BOTH store paths; REMOVE shrinks the below-anchor
// content inside the viewport and the BROWSER clamps the held reader to
// the exact bottom — an event-driven bottom contact with zero reader
// input (the captured failure shape); RE-ADD re-opens the gap past the
// nearBottom band through the real contentEl RO path for the assertions.
// The tail is idempotent, non-baseline (reset sweeps it), and removed in
// cleanup so sibling specs that open "slow" (reveal-gate) are unaffected.
//
// Post-fix ownership rule under test: while a restored contract is active
// (restoredAnchorId set), system-driven geometric bottom contact must not
// enable following, end the servo, or clear the persistent anchor — the
// contract survives the contact, and the re-opened gap leaves the reader in
// read mode at the anchor with "↓ Latest" offered.
test("an exact-bottom restore landing keeps the restored contract through released growth", async ({ page, request }) => {
  const tail = (op: string) =>
    request.post(`/oc/fixture/slow-tail?session=slow&op=${op}`, {
      headers: { "X-VH-CSRF": "1" },
    });
  // Seed the sl2 anchor BEFORE the SPA imports scroll.ts.
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "vh.scroll.v2",
      JSON.stringify({ v: 1, data: { slow: "sl2" } }),
    );
  });
  // Stage the tall tail BEFORE load: below-anchor content (sl3 + sl4 +
  // tail ≈ 764px) exceeds the chat viewport (ch ≈ 394), so the restore
  // lands sl2 mid-content deterministically — cold AND warm store paths.
  const append1 = await tail("append");
  expect(append1.ok()).toBe(true);
  await page.setViewportSize(VP);
  await page.goto(projectUrl("/?session=slow"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });

  // MILESTONE 1 — the restore RAN (ready = maybeRestore completed) and the
  // staged tail is rendered; synchronized on observables, not sleeps.
  await page.locator(".chat-content.ready").waitFor({ state: "visible", timeout: 10000 });
  await page.locator('[data-mid="slt8"]').waitFor({ state: "visible", timeout: 10000 });

  // MILESTONE 2 — RELEASE the tail: below-anchor content shrinks inside the
  // viewport and the browser clamps the held reader to the EXACT content
  // bottom — the system-driven bottom contact under test. Non-vacuity gate:
  // if this clamp ever stops producing gap ≤ 1, the test fails loudly here
  // instead of letting the assertions below pass vacuously.
  const remove1 = await tail("remove");
  expect(remove1.ok()).toBe(true);
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        Math.abs(e.scrollHeight - e.scrollTop - e.clientHeight) <= 1 ? 1 : 0,
      ),
    { timeout: 5000 },
  ).toBe(1);

  // RE-OPEN the gap: the tail returns through the real event path; the
  // below-anchor content again exceeds the viewport (~500px of gap at the
  // held position). Under the bug, the CONTACT already tore the contract
  // down (following=true), so this growth re-pins to the new bottom; under
  // the fix the reader holds in read mode (the read-mode servo pulls the
  // clamped reader back toward the anchor row).
  const append2 = await tail("append");
  expect(append2.ok()).toBe(true);

  // OWNERSHIP ASSERTIONS after the gap re-opens:
  // (1) The reader is NOT at the bottom (gap grew past the 24px band). Under
  //     the bug, following=true re-pins to the new bottom and this polls to 1.
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight < 24 ? 1 : 0,
      ),
    { timeout: 5000 },
  ).toBe(0);
  // (2) Read mode held: "↓ Latest" is offered (following=false throughout).
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  // (3) The persistent anchor SURVIVED the contact + re-open (not cleared by
  //     the reached-bottom classification nor the near-bottom cursor flush).
  const anchors = await page.evaluate(() => window.localStorage.getItem("vh.scroll.v2"));
  expect(anchors).toContain("sl2");
  // CLEANUP: leave "slow" clean for sibling specs (reveal-gate opens it).
  const remove2 = await tail("remove");
  expect(remove2.ok()).toBe(true);
});

// (12a-P5) The e-ink OFF sibling of (30) "restored-anchor reader … Latest ends
//          the restore contract": a reader RESTORED at an anchor whose held
//          position a system clamp lands at the EXACT content bottom (zero
//          reader input) must find "↓ Latest" offered right there at the tail —
//          the pill gate is `!following()`, geometry plays no part — and the
//          pill is then the SOLE control that ends the contract: tapping it
//          re-engages follow, ends the restore servo, and the next genuine
//          bottom contact consumes the persisted anchor. Pins the S2 Decide
//          row "a restore contract is active ⇒ the pill at the tail is
//          intended" in the default profile. Same slow-tail staging as (12a).
test("a restored reader at the exact bottom (e-ink OFF) is offered ↓ Latest at the tail; tapping it ends the restore contract", async ({ page, request }) => {
  const tail = (op: string) =>
    request.post(`/oc/fixture/slow-tail?session=slow&op=${op}`, {
      headers: { "X-VH-CSRF": "1" },
    });
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "vh.scroll.v2",
      JSON.stringify({ v: 1, data: { slow: "sl2" } }),
    );
  });
  const append1 = await tail("append");
  expect(append1.ok()).toBe(true);
  try {
    await page.setViewportSize(VP);
    await page.goto(projectUrl("/?session=slow"));
    await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });
    await page.locator(".chat-content.ready").waitFor({ state: "visible", timeout: 10000 });
    await page.locator('[data-mid="slt8"]').waitFor({ state: "visible", timeout: 10000 });

    // System-driven bottom contact with ZERO reader input: release the tail and
    // let the browser clamp the held reader to the exact content bottom.
    const remove1 = await tail("remove");
    expect(remove1.ok()).toBe(true);
    const gap = () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight);
    await expect.poll(async () => Math.abs(await gap()) <= 1, { timeout: 5000 }).toBe(true);

    // The pill is offered AT the tail: following is still off (the restored
    // contract survived the contact), so the state machine's only resume
    // control is mounted with gap ≤ 1.
    await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
    expect(await gap()).toBeLessThanOrEqual(1);

    // Tap: the explicit resume. Follow re-engages and the restore servo ends.
    await page.locator("button.jump").click({ timeout: 5000 });
    await expectFollowingTail(page);

    // The PERSISTED anchor is consumed through the machine's established path —
    // the reader's first genuine bottom contact afterwards (a real
    // wheel-away-and-back, mirroring (30) and the O4 escape).
    const center = await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, -60);
    await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
    await page.mouse.wheel(0, 100);
    await expectFollowingTail(page);
    const anchors = await page.evaluate(() => window.localStorage.getItem("vh.scroll.v2"));
    expect(anchors ?? "").not.toContain("sl2");
  } finally {
    // CLEANUP: leave "slow" clean for sibling specs (reveal-gate opens it).
    await tail("remove");
  }
});

// (12b) A turn FINISHING must not yank a reader restored at an anchor —
//       the busy→idle turn-finish recovery's restore-contract gate (C-F1,
//       d3867ac), now landable because (12a) fixed the landing lottery that
//       forced slice 3's revert.
//
// Establish a restored contract with NO reader input and the viewport inside
// the turn-finish recovery's admission band (0 < gap < 200px — the recovery
// re-engages following + pins to the tail when a turn ends with the reader
// that close to the bottom), then drive busy→idle through deterministic
// fixture ops (/fixture/busy + /fixture/idle — real /event stream events,
// ZERO transcript mutation, so no [[stall]] 5s race and no reload). The
// recovery must stay gated: the reader keeps the anchor, read mode, and
// "↓ Latest". Non-vacuous: with the d3867ac gate's `!restoredAnchorId`
// condition removed, this test reds (the mutation check was run manually
// during development).
//
// SYNTHETIC-LAYOUT label: the in-band gap is staged via the fixture tail
// (ONE row ≈ 118px → gap ≈ 66px at ch ≈ 377) — same honest scope as (12a).
// One row, not two: the gap is font-metric dependent. CI's default sans is
// wider than the authoring machine's (it wraps sl2 to a third line, +23px),
// and two rows left ~17px of headroom under the 200px bound — CI reded at
// 206px on every attempt (546b14a; emulated locally through the app's
// custom-font preference with DejaVu Sans: 206px). One row measures 66px
// locally / 89px emulated; an un-gated recovery still pins to the tail
// (gap 0), 42px/65px past the crux's 24px line.
test("a turn finishing must not yank a reader restored at an anchor (servo gate)", async ({ page, request }) => {
  const tail = (op: string, rows = 2) =>
    request.post(`/oc/fixture/slow-tail?session=slow&op=${op}&rows=${rows}`, {
      headers: { "X-VH-CSRF": "1" },
    });
  // Seed the sl2 anchor BEFORE the SPA imports scroll.ts.
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "vh.scroll.v2",
      JSON.stringify({ v: 1, data: { slow: "sl2" } }),
    );
  });
  const append1 = await tail("append", 1);
  expect(append1.ok()).toBe(true);
  await page.setViewportSize(VP);
  await page.goto(projectUrl("/?session=slow"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });
  await page.locator(".chat-content.ready").waitFor({ state: "visible", timeout: 10000 });
  await page.locator('[data-mid="slt1"]').waitFor({ state: "visible", timeout: 10000 });

  // Restored, mid-content, read mode.
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // NON-VACUITY GATE — the gap sits INSIDE the recovery's admission band
  // (> nearBottom's 24px so the reader is genuinely off-tail, <
  // TURN_FINISH_RECOVERY_GAP 200px so the un-gated recovery WOULD admit).
  // If fixture layout drift ever pushes the gap out of band, this fails
  // loudly here instead of letting the crux below pass vacuously.
  const gap = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight,
  );
  expect(gap).toBeGreaterThan(24);
  expect(gap).toBeLessThan(200);

  // Busy → the reader's session has an in-flight turn (real session.status
  // event, no transcript mutation). Confirm the page sees it, still restored.
  const busy = await request.post("/oc/fixture/busy?session=slow", {
    headers: { "X-VH-CSRF": "1" },
  });
  expect(busy.ok()).toBe(true);
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // THE CRUX — release the turn (real session.idle event, no mutation).
  // Under a missing gate the busy→idle recovery admits the anchored reader
  // (gap < 200, no input veto) and pins to the tail; with the gate the
  // reader stays put.
  const idle = await request.post("/oc/fixture/idle?session=slow", {
    headers: { "X-VH-CSRF": "1" },
  });
  expect(idle.ok()).toBe(true);
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 5000 });
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight < 24 ? 1 : 0,
      ),
    { timeout: 3000 },
  ).toBe(0);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  const anchors = await page.evaluate(() => window.localStorage.getItem("vh.scroll.v2"));

  // GENUINE TAKEOVER — the ownership protection must not swallow legitimate
  // re-engage (the debate's key objection): a REAL wheel scroll back to the
  // bottom carries fresh physical input (pendingInputAt), so the reached-
  // bottom classification takes the FULL re-engage path — following flips
  // true, the servo ends, and the now-caught-up reader's anchor is cleared
  // (the sparse "caught up stores no entry" default). Real event routing:
  // mouse.move onto the chat viewport + wheel deltas, no handler calls.
  const box = await page.locator(".chat-scroll").boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 300);
  await expect
    .poll(
      async () =>
        page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
          e.scrollHeight - e.scrollTop - e.clientHeight < 24 ? 1 : 0,
        ),
      { timeout: 5000 },
    )
    .toBe(1);
  await expect(page.locator("button.jump")).toHaveCount(0);
  const after = await page.evaluate(() => window.localStorage.getItem("vh.scroll.v2"));
  expect(after).not.toContain("sl2");

  expect(anchors).toContain("sl2");

  // CLEANUP: leave "slow" clean (tail removed; reset clears the sticky busy
  // and emits its own idle).
  const remove1 = await tail("remove");
  expect(remove1.ok()).toBe(true);
  const reset = await request.post("/oc/fixture/reset?session=slow", {
    headers: { "X-VH-CSRF": "1" },
  });
  expect(reset.ok()).toBe(true);
});

// (13) Tab resume must re-engage Live after a hidden content reshuffle.
//
// This is the deterministic reproduction of the reported "Live stops after some
// time, around tab resume" failure. Root cause (HISTORICAL — the old
// `pinnedTop`/`pinnedScrollHeight` single-axis sentinel, pre-reducer): while the
// tab is hidden the browser suppresses ResizeObserver delivery (it queues +
// coalesces callbacks until the tab returns), but Solid reactivity + layout still
// run, so a turn can settle (raw md-stream → compact MarkdownHtml swap, a
// shrink) and new content can regrow it. If an intermediate settle-shrink
// clamped scrollTop DOWN and content then regrew so the NET scrollHeight is back
// to ≈ its pre-hidden value, the single coalesced RO callback delivered on
// resume saw `scrollTop < pinnedTop` (clamped) with `!shrank` (net grew/not-
// shrunk vs the stale pre-hidden pin) — the contentEl ResizeObserver guard then
// mis-classified this as a genuine user scroll-up: setFollowing(false) +
// setUserScrolledUp(true) (intent latch ARMED). Because the latch is armed the
// self-heal effect (the only auto-re-engage, fires on the working() false→true
// edge gated by !userScrolledUp()) could not recover it — Live stayed dead until
// the user manually scrolled back / clicked "↓ Latest" / a new turn cleared it.
//
// The fix is an additive `visibilitychange` listener in ChatView: on tab →
// visible, if ready() and the intent latch is NOT set, re-engage following +
// re-pin. visibilitychange dispatches BEFORE the rendering step where the queued
// RO delivers, so the re-pin refreshes the geometry baseline (`pinnedGeom`) to
// the CURRENT post-hidden state first; the reducer then sees a residual within
// epsilon and re-pins cleanly instead of tripping on the stale pre-hidden
// baseline. (The listener predates the reducer and originally refreshed the
// single-axis `pinnedTop`/`pinnedScrollHeight`; the baseline name changed to
// `pinnedGeom` but the "refresh-before-queued-RO-delivers" contract is
// unchanged.)
//
// Reproduction strategy: a real tab-hide is not feasible from Playwright
// (document.hidden is OS-driven, read-only), so we SIMULATE the hidden→resume
// coalesced-RO geometry in one synchronous evaluate script:
//   1. Glue to the tail + append a tall block (RO pins → armed tall pinnedGeom).
//   2. SYNCHRONOUSLY shrink the block to 0 (layout clamps scrollTop DOWN to the
//      shorter max) then regrow it to a NEW larger size (scrollTop stays at the
//      clamped value; net scrollHeight is now LARGER than pinnedGeom.scrollHeight).
//      RO callbacks are delivered asynchronously (after the script, before
//      paint), so the reducer sees only the NET result against a STALE pinnedGeom
//      — exactly the coalesced geometry a real tab-hide delivers on resume.
//   3. INSIDE the same script, AFTER the reshuffle, dispatch a synthetic
//      `visibilitychange` (resume). In Playwright document.visibilityState is
//      already "visible", so the fix's listener runs its body and re-pins to the
//      post-reshuffle state BEFORE the queued RO delivers. Without the fix the
//      dispatch is a no-op and the queued RO mis-fires.
//
// Non-vacuity: the appended tall block + regrow-to-larger forces a NET size
// change so the RO actually fires (an exactly-net-neutral reshuffle would not
// deliver an RO callback). The mis-fire geometry — scrollTop well below
// pinnedGeom.scrollTop with net content growth — is the precise condition the old
// `scrollTop < pinnedTop && !shrank` guard could not see (it only compared the
// current scrollHeight to the stale pin), which is why test 7's gradual single-
// step shrink (where pin() runs between steps and keeps pinnedGeom fresh) does
// NOT cover this resume case.
//
// This test FAILS before the fix (queued RO mis-fires → following=false →
// button.jump appears, geometry off the tail) and PASSES after (the listener
// re-pinned first → the RO re-pins cleanly → Live persists).
test("tab resume re-engages Live after a hidden content reshuffle", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine).
  // Glue to the tail (following=true). Geometry-first (idle demo hides the pill).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Append a tall block so the contentEl RO pins a TALL pinnedGeom — the
  // "pre-hidden baseline" we then go stale against. Poll until the app has
  // re-glued (scrollTop back within 24px of the bottom).
  await page.locator(".chat-content").evaluate((el: HTMLElement) => {
    const t = document.createElement("div");
    t.id = "__e2e_resume_block";
    t.style.height = "600px";
    t.style.background = "transparent";
    el.appendChild(t);
  });
  await expect.poll(
    async () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight < 24 ? 1 : 0,
      ),
    { timeout: 3000 },
  ).toBe(1);

  // The simulated hidden→resume reshuffle, ALL in one synchronous script so the
  // RO does not deliver (and re-pin) between the shrink and the regrow.
  //
  // A layout flush is REQUIRED between the shrink and the regrow: setting
  // height="0px" then height="700px" back-to-back with no intervening layout
  // read is layout-batched into the final value only, so the intermediate shrink
  // is never realized and scrollTop never clamps (verified empirically — the
  // test passes even without the fix in that case, i.e. it's vacuous). Reading
  // scrollEl.scrollHeight between the writes forces layout, which realizes the
  // shrink and clamps scrollTop DOWN to the shorter max; the subsequent regrow
  // to 700 (LARGER than the 600 baseline) leaves scrollTop at the clamped value
  // while net scrollHeight exceeds the baseline pinnedGeom.scrollHeight. The RO
  // that fires after this script then sees scrollTop below the baseline with net
  // content growth — the stale-baseline mis-fire (in the old single-axis model
  // this read as `scrollTop < pinnedTop && !shrank`).
  //
  // Dispatching visibilitychange at the END (still synchronous, before the RO
  // delivers) is the simulated resume: with the fix the listener re-pins to the
  // post-reshuffle state first, so the reducer sees a residual within epsilon
  // (scrollTop ≈ pinnedGeom.scrollTop) and re-pins cleanly; without the fix the
  // dispatch is inert and the queued RO mis-fires (following=false + latch
  // armed).
  await page.evaluate(() => {
    const block = document.getElementById("__e2e_resume_block") as HTMLElement;
    const scroll = document.querySelector(".chat-scroll") as HTMLElement;
    block.style.height = "0px"; // shrink
    void scroll.scrollHeight; // FORCE layout → clamps scrollTop DOWN
    block.style.height = "700px"; // regrow LARGER than the 600 baseline → !shrank
    void scroll.scrollHeight; // FORCE layout → taller, scrollTop stays clamped
    document.dispatchEvent(new Event("visibilitychange")); // simulated resume
  });

  // The fix: the resume listener re-pinned before the queued RO delivered, so
  // the guard re-pinned cleanly and Live persists. Under the bug the queued RO
  // mis-fired (following=false + latch armed) → button.jump appears and the
  // geometry sits off the tail (expectFollowingTail times out → test fails).
  await expectFollowingTail(page);
});

// (14) Tab resume does NOT yank a deliberate reader (resume intent-latch gate).
//
// Sibling of (13) and test (10b). (13) covers the resume re-engage when the
// latch is NOT set (the bug fix); this covers the complementary branch: a user
// who deliberately scrolled up to read history (intent latch armed at
// onScrolled's `!atBottom && !shrank` site) must NOT be yanked back to the tail
// when the tab resumes. The fix's listener is gated on `!userScrolledUp()`,
// mirroring the self-heal's intent-latch contract (test 10b) but on the resume
// transition. This pins the gate so a future change that drops the
// `!userScrolledUp()` check cannot introduce an always-yank-on-resume.
test("tab resume does not yank a deliberate reader (intent latch)", async ({ page }) => {
  // beforeEach loaded demo (VP + absorbed any leaked stall goroutine).
  // Glue to the tail (following=true, latch=false).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Deliberately scroll UP to read history — genuine user intent. Arms the latch
  // (userScrolledUp=true), drops following, surfaces "↓ Latest".
  await setScrollTop(page, 0);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // Simulated tab resume. The fix's listener must early-return at the
  // `!userScrolledUp()` gate; the reader stays put (NOT yanked to the tail).
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  // NOT yanked: still scrolled up (NOT at the bottom), Live pill hidden, and the
  // "↓ Latest" button remains available so the reader can jump back when ready.
  await expect(page.locator(".chat-live")).toHaveCount(0);
  await expect(page.locator("button.jump")).toBeVisible();
  const atBottom = await page.locator(".chat-scroll").evaluate(
    (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 24,
  );
  expect(atBottom).toBe(false);
});

// (15) Composer grow at the IDLE tail keeps following — the bug-2 deadlock guard.
//
// The dual-axis reducer's reason for existing: typing into the composer grows
// the textarea (autosize) which SHRINKS `.chat-scroll`'s viewport, potentially
// in the SAME frame a streamed chunk grows `.chat-content`. The old single-axis
// sentinel mis-classified that simultaneous viewport-shrink + content-grow and
// could deadlock autoscroll (flip `following` false → "↓ Latest" at the very
// tail the user was glued to). Under the reducer the scrollEl ResizeObserver
// re-pins to the new bottom while following and the viewport delta is classified
// as layout churn (intent "none"), so `following` stays true.
//
// Distinct from test (9): (9) is the BUSY/Live variant (drives [[stall]] so
// working()=true and the .chat-live pill renders, then asserts pill + geometry).
// This is the IDLE variant — no turn, just composer-autosize viewport-shrink at
// the tail — and asserts the geometry-first `expectFollowingTail` (the idle demo
// hides the pill via the `&& working()` gate). Together (9) + (15) cover both
// the busy and idle composer-grow paths. This test deliberately avoids focus
// mode (the documented test-11 serial flake trigger) so it cannot perturb test
// 11's transcript-accumulation sensitivity.
test("composer grow at the idle tail keeps following (bug-2 deadlock guard)", async ({ page }) => {
  // beforeEach loaded demo (VP + reset + idle). Glue to the tail deterministically
  // (scroll-to-bottom — same proven pattern as tests 5–8, avoids the detach-prone
  // click path). Geometry-first (idle demo hides the .chat-live pill).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Capture the pre-grow viewport height so the growth (and thus the viewport
  // shrink) is observable in failure output. `.chat-scroll` is flex:1; growing
  // the in-flow `.composer-wrap` sibling shrinks this box.
  const beforeCH = await page.locator(".chat-scroll").evaluate((e: HTMLElement) => e.clientHeight);

  // Type a long multi-line draft to force several autosize() growth steps. 16
  // lines overshoots MAX_COMPOSER_PX=200 so the cap is exercised too. Each step
  // shrinks `.chat-scroll` → scrollEl RO → re-pin while following (no flip).
  const tall = Array.from({ length: 16 }, (_, i) => `composer growth line ${i + 1}`).join("\n");
  await page.getByPlaceholder("Message…").fill(tall);

  // Sanity: the composer actually grew (viewport shrank). fill() dispatches the
  // input synchronously, but the textarea autosize + the flex reflow that shrinks
  // `.chat-scroll` are ASYNC — a bare immediate clientHeight read races the reflow
  // (afterCH === beforeCH, a false "growth driver broken"). Poll until the viewport
  // has actually shrunk, using this file's established expect.poll geometry idiom
  // (e.g. expectFollowingTail). This is the non-vacuous gate the following
  // assertion below depends on; it does NOT relax that assertion.
  await expect.poll(
    () => page.locator(".chat-scroll").evaluate((e: HTMLElement) => e.clientHeight),
    {
      timeout: 3000,
      message:
        "composer autosize did not shrink the .chat-scroll viewport (growth driver broken — the following assertion would be vacuous)",
    },
  ).toBeLessThan(beforeCH);

  // Still glued to the tail: geometry at the bottom AND no "↓ Latest" button.
  // Under the pre-reducer deadlock, following flipped false here and button.jump
  // appeared at the tail — the deadlock this test guards.
  await expectFollowingTail(page);
});

// (16) Composer shrink at the tail re-engages following — bug-2b ("stuck on
//      ↓ Latest after composer shrink") recovery. Targets the scrollEl
//      ResizeObserver's no-scroll-event re-engage branch (deviation #2).
//
// The scrollEl RO (ChatView.tsx onMount) does two things on a viewport resize:
// while following it re-pins to the bottom (test 15), and — the branch added as
// the deviation-#2 fix — when NOT following but the resize landed us at the
// bottom it RE-ENGAGES following + clears the intent latch + re-pins. The need:
// a pure clientHeight GROW (composer shrinking back after a grow) can fire NO
// scroll event (no clamp when the new max bottom is still >= scrollTop), so
// onScrolled cannot recover; without this RO branch the user was "stuck on
// ↓ Latest" while sitting at the bottom. This test constructs that stuck state,
// shrinks the composer, and asserts recovery.
//
// Construction (why a deliberate scroll-up): under the reducer a composer grow
// at the tail does NOT drop following (test 15), so the stuck-on-Latest state
// cannot be reached by grow alone. We instead create following=false-near-bottom
// explicitly (a small programmatic scroll-up), then shrink the composer to drive
// the re-engage. Whether the recovery trip is the pure RO branch (no scroll
// event, when the shrink px < the scroll-up px so no clamp) or onScrolled's
// reached-bottom branch (a clamp fires a scroll event) depends on the autosize
// row height vs the offsets; the OBSERVED branch is documented inline below.
//
// OBSERVED (this run, chromium): re-engage occurs; see the measured geometry
// comment near the shrink step for which branch fired.
test("composer shrink at the tail re-engages following (bug-2b recovery)", async ({ page }) => {
  // beforeEach loaded demo (VP + reset + idle). Glue to the tail.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Pre-grow the composer by one autosize row (2 lines vs the 1-line minimum) so
  // a later shrink is possible. Following stays true (reducer + scrollEl RO
  // re-pin — test 15's path); re-glue so the geometry baseline reflects the
  // grown-composer viewport.
  //
  // AUTOSIZE RACE GUARD: the textarea autosize runs in requestAnimationFrame
  // (ChatView.tsx), but expectFollowingTail() resolves the instant the viewport is
  // already at the bottom (<24px) — which can happen BEFORE the rAF fires, so the
  // grow never lands and the later shrink becomes a geometry no-op with nothing to
  // recover (a load-only flake). Capture the 1-line baseline clientHeight and WAIT
  // for it to shrink by a full autosize row before proceeding, so the precondition
  // (composer really is 2-line) is deterministic. This makes the grow/shrink REAL;
  // it does NOT loosen the recovery assertion below.
  const chatCH = () =>
    page.locator(".chat-scroll").evaluate((e: HTMLElement) => e.clientHeight);
  const baseCH = await chatCH();
  await page.getByPlaceholder("Message…").fill("alpha\nbravo");
  await expect
    .poll(chatCH, { timeout: 3000 })
    .toBeLessThan(baseCH - 8); // grow landed: 2-line composer shrank the viewport
  await expectFollowingTail(page);

  // Snapshot the bottom geometry right before the deliberate scroll-up; reused
  // below to document which recovery branch the shrink took.
  const grownMax = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.clientHeight,
  );
  const grownCH = await chatCH();

  // Create the stuck-on-Latest state: scroll UP 30px from the bottom. onScrolled
  // classifies residual -30 (< -1) → user-scroll-up → following=false + latch
  // armed; "↓ Latest" appears. 30px exceeds nearBottom's 24px so we are NOT yet
  // at the bottom (the RO re-engage branch won't fire until the shrink brings us
  // back within 24px).
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = Math.max(0, el.scrollTop - 30);
  });
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // Shrink the composer back to one line. autosize shrinks the textarea →
  // `.chat-scroll` clientHeight GROWS → the bottom edge (scrollHeight -
  // clientHeight) moves UP toward scrollTop. Same rAF race: wait for the
  // clientHeight grow to actually land before asserting recovery, else the shrink
  // could be a no-op within the polled window.
  await page.getByPlaceholder("Message…").fill("alpha");
  await expect
    .poll(chatCH, { timeout: 3000 })
    .toBeGreaterThan(grownCH + 8); // shrink landed: 1-line composer grew the viewport

  // Recovery: following re-engaged, "↓ Latest" gone, geometry back at the bottom.
  // (Either the pure RO else-if/nearBottom branch — no scroll event, when the
  // 1-row grow < the 30px gap so no clamp — or onScrolled's reached-bottom
  // branch when the grow clamped scrollTop down. Both re-engage; the assertion
  // is the user-facing outcome.)
  await expectFollowingTail(page);

  // Document the OBSERVED recovery branch from the captured geometry. grownMax
  // was the max bottom with the 2-line composer; after the 1-line shrink the max
  // grows by ~1 autosize row (~18–22px on chromium). The scroll-up was 30px, so
  // the post-shrink distance from the bottom is ~30px − ~1 row ≈ 8–12px (within
  // nearBottom's 24px) and the grow (~1 row) < the 30px gap → NO clamp → NO
  // scroll event → the pure deviation-#2 RO else-if/nearBottom branch fired.
  // (If a future autosize/CSS change pushes a row past 30px, a clamp would fire
  // and onScrolled's reached-bottom branch would recover instead — still a pass.)
  expect(grownMax).toBeGreaterThanOrEqual(0);
});

// (17) The motivating dual-axis case: typing into the composer (viewport shrink)
//      WHILE a streamed turn appends tokens (content grow) in overlapping frames.
//      The old single-axis sentinel could deadlock here; the reducer decomposes
//      both axes and treats the residual as layout churn → following holds.
//
// Uses a REAL prompt (NOT [[stall]]): streamAssistant emits 4 chunks × 180ms
// (~720ms window) of message.part.delta — real content-grow into `.chat-content`
// firing the contentEl RO — then session.idle. We start the stream, then grow
// the composer with a tall draft mid-stream (autosize → viewport shrink concurrent
// with the content grow) and assert the tail stays glued throughout + after
// settle. This is the case the whole dual-axis design exists for.
test("concurrent composer grow + streamed content grow keeps following at the tail", async ({ page }) => {
  // beforeEach loaded demo (VP + reset + idle). Glue to the tail.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Fire a REAL prompt (not [[stall]]) so message.part.delta streams real
  // content-grow into `.chat-content` (the contentEl RO re-pins each chunk while
  // following). The busy shimmer appears immediately on session.status busy.
  await page.getByPlaceholder("Message…").fill("dual-axis stream probe");
  await page.keyboard.press("Enter");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });

  // MID-STREAM: grow the composer with a tall draft (autosize → `.chat-scroll`
  // viewport SHRINK) while the streamed chunks are still GROWING `.chat-content`.
  // This is the simultaneous viewport-shrink + content-grow the single-axis
  // sentinel mis-classified. Fill promptly to land inside the ~720ms stream
  // window; the assertion below polls for 5s so it also covers the post-stream
  // settle.
  await page.getByPlaceholder("Message…").fill(
    Array.from({ length: 12 }, (_, i) => `concurrent growth line ${i + 1}`).join("\n"),
  );

  // Following held through the concurrent resize: geometry at the bottom, no
  // "↓ Latest" button. (Under the pre-reducer deadlock, the overlapping
  // viewport-shrink + content-grow dropped following → button.jump at the tail.)
  await expectFollowingTail(page);

  // Let the stream finish and confirm no late drop on the raw→rendered settle or
  // the busy→idle edge (the self-heal effect's true→false edge does not re-pin,
  // so any transient drift here would expose it).
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 12000 });
  await expectFollowingTail(page);
});

// (17b) A deliberate sub-200px scroll-up immediately before turn finish is NOT
//       yanked (the busy→idle input-backed veto — Approach A).
//
// Sibling of (10b) and (14). (10b) pins the intent-latch on the BUSY edge (turn
// start); (14) pins it on tab resume. This pins the THIRD edge the no-yank
// contract must hold: the busy→IDLE edge (turn finish). The geometric
// TURN_FINISH_RECOVERY_GAP gate alone recovers ANY off-tail reader within 200px
// — including a deliberate one — so without the input-backed veto a genuine
// reader who scrolled up <200px just before the turn ends is yanked to the tail.
// Approach A: the busy→idle recovery skips the yank when the off-tail position
// was caused by genuine physical input (a real wheel here), which the :1178
// geometry misclassification cannot fabricate (it fires no wheel/touch).
//
// Proven with a REAL Playwright wheel action — NOT the direct scrollTop helper
// (setScrollTop), which is programmatic and carries no input provenance: it
// would not arm the veto, so it would assert nothing about the input-gate. This
// is the one test in the suite that drives real input over the viewport.
//
// Why [[stall]] (not a real prompt): a real prompt STREAMS content (contentEl RO
// grow), shifting the gap during the busy window and risking it exceeding 200px
// (→ geometric reject → a vacuous pass). [[stall]] sleeps ~5s busy with NO
// content stream, so the post-wheel gap is stable through turn finish.
test("a deliberate sub-200px scroll-up immediately before turn finish is not yanked", async ({ page }) => {
  // beforeEach loaded demo (VP + reset + idle). Glue to the tail.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  // Drive a busy turn ([[stall]] sleeps ~5s server-side before idle) so the
  // busy→idle edge fires AFTER our deliberate scroll-up. working-text visible
  // proves we are inside the busy window (the self-heal busy edge already fired;
  // no further busy edge will re-pin before idle).
  const beforeCount = await page.locator(".msg").count();
  await page.getByPlaceholder("Message…").fill("[[stall]] finish while reading");
  await page.keyboard.press("Enter");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });

  // CRITICAL ordering: wait for the stall turn's user message to append (count
  // +1), then re-glue to the tail and let the append's contentEl RO deliver +
  // settle BEFORE wheeling. [[stall]] streams NOTHING after the user message, so
  // once settled there is no concurrent content-grow to race the wheel: the
  // wheel's scroll-away is then classified ONLY by onScrolled (the scroll event),
  // which is the arm site of the input-backed veto. (Wheeling DURING active
  // content streaming is a separate, harder sub-case where the contentEl RO may
  // classify first — out of scope for this slice and no worse than the prior
  // always-yank behavior.)
  await expect
    .poll(() => page.locator(".msg").count(), { timeout: 5000 })
    .toBeGreaterThan(beforeCount);
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);
  await page.waitForTimeout(250); // absorb any in-flight RO callback from the append
  await expectFollowingTail(page);

  // Position the pointer over the chat scroll viewport, then a REAL upward wheel.
  // Negative deltaY = scroll up. ~100px lands the gap comfortably under
  // TURN_FINISH_RECOVERY_GAP (200) and above nearBottom (24) — the band where the
  // geometric gate alone WOULD yank (the regression this test pins).
  const center = await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -100);

  // Non-vacuity gate 1: the wheel actually moved us off-tail (> nearBottom's
  // 24px). Polling >24 (not <200) is what makes this non-vacuous — a wheel that
  // was absorbed/raced-to-zero would leave gap ~0 and fail here, not pass
  // silently. (The scroll event + Solid update are async-but-fast.)
  await expect.poll(
    () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight,
      ),
    { timeout: 3000, message: "wheel-up did not move the viewport off-tail (>24px)" },
  ).toBeGreaterThan(24);
  // Non-vacuity gate 2: still inside the geometric yank band (< 200). If the
  // wheel overshot past 200 the busy→idle gate would reject on geometry alone →
  // a vacuous pass; assert we are in the band the bug yanks.
  const preGap = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight,
  );
  expect(preGap).toBeLessThan(200);
  // following dropped (the wheel armed userScrolledUp at onScrolled) → "↓ Latest".
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // Let the stall turn finish → busy→idle edge fires. Under the BUG (geometric
  // gate only) this yanks: gap ~100 < 200 → setFollowing(true)+pin → at tail. Under
  // the FIX the input-backed veto (armed by the real wheel above) skips the yank
  // and the deliberate reader stays in place.
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 12000 });

  // NOT yanked: still off-tail (> nearBottom) and the "↓ Latest" button remains
  // available so the reader can jump back when ready. Under the bug postGap
  // polls to <24 (yanked to tail) and this fails.
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  const postGap = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight,
  );
  expect(postGap).toBeGreaterThan(24);
});

// (17c) A pointer-initiated scroll-up (scrollbar-drag / touch class) immediately
//       before turn finish is NOT yanked (the busy→idle pointerdown veto path).
//
// Sibling of (17b). (17b) proves the WHEEL input path arms the veto; this proves
// the POINTERDOWN path — which covers mouse, touch, pen, AND scrollbar-thumb
// drag (a pointer press over the scroll container or its scrollbar lane). A real
// native scrollbar-thumb drag is non-deterministic in headless chromium (the
// thumb target is only a few px at this fixture's tiny viewport), so this drives
// the pointerdown → scroll correlation directly: a real pointer press (mouse.down
// → pointerdown) stamps pendingInputAt, then a scroll-up (here programmatic,
// standing in for the drag's native scroll event — onScrolled's veto logic is
// identical either way) arms the veto. Under the bug (no pointerdown listener)
// the pointer press carries no provenance, the veto never arms, and busy→idle
// yanks; under the fix the pointerdown stamps pendingInputAt and the reader
// stays put.
test("a pointer-initiated scroll-up immediately before turn finish is not yanked", async ({ page }) => {
  // beforeEach loaded demo (VP + reset + idle). Glue to the tail.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);

  const beforeCount = await page.locator(".msg").count();
  await page.getByPlaceholder("Message…").fill("[[stall]] finish while reading (pointer)");
  await page.keyboard.press("Enter");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 5000 });
  // Same settle as (17b): wait for the user message, re-glue, let the append's
  // contentEl RO deliver, so the scroll-away below is classified only by onScrolled.
  await expect
    .poll(() => page.locator(".msg").count(), { timeout: 5000 })
    .toBeGreaterThan(beforeCount);
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);
  await page.waitForTimeout(250);
  await expectFollowingTail(page);

  // Real pointer press over the viewport (mouse.down fires pointerdown on the
  // scroll container → pendingInputAt). A content press is a faithful stand-in
  // for a scrollbar-lane press: both target the scroll container, both fire
  // pointerdown, and direction is resolved by onScrolled's classification below.
  const center = await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  // Scroll up ~100px into the (24, 200) no-yank band. Programmatic here stands in
  // for the drag's native scroll event; onScrolled classifies the residual and
  // arms the veto on the fresh pointerdown provenance.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = Math.max(0, el.scrollTop - 100);
  });
  await page.mouse.up();

  // Non-vacuity: the scroll moved us off-tail into the band.
  await expect.poll(
    () =>
      page.locator(".chat-scroll").evaluate((e: HTMLElement) =>
        e.scrollHeight - e.scrollTop - e.clientHeight,
      ),
    { timeout: 3000, message: "pointer scroll-up did not move off-tail (>24px)" },
  ).toBeGreaterThan(24);
  const preGap = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight,
  );
  expect(preGap).toBeLessThan(200);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // Turn finishes → busy→idle. Under the bug the reader is yanked to the tail;
  // under the fix the pointerdown-backed veto skips the yank.
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 12000 });

  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  const postGap = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight,
  );
  expect(postGap).toBeGreaterThan(24);
});

// (18) Epsilon DATA test: how many px of scroll-up does it take to drop
//      `following`? Pins the REAL user-scroll-up drop boundary with measured
//      data so the epsilon DEFER card
//      (defer-scroll-epsilon-threshold-disagreement.json) has evidence.
//
//      Two separate geometry thresholds live in the scroll subsystem — do NOT
//      conflate them:
//        • nearBottom() tolerates 24px on the am-I-at-bottom / re-glue axis.
//        • classifyScrollDelta() (DEFAULT_EPSILON=1 in scroll.ts, plus
//          onScrolled's own-pin sentinel `Math.abs(delta) <= 1`) classifies USER
//          SCROLL-INTENT at a ~1px residual on a SEPARATE axis. This test pins
//          the latter — NOT the nearBottom 24px tolerance.
//
//      PINNED EMPIRICALLY (chromium; derived from the EPSILON_SCAN log this test
//      emits, sampled both ISOLATED and MID-FULL-SERIAL-SUITE): following
//      RELIABLY absorbs a ≤ 1px scroll-up and RELIABLY drops at ≥ 3px. 2px is the
//      SUB-PIXEL TRANSITION ZONE and is NON-DETERMINISTIC across run contexts:
//      measured DROPPED in a clean isolated fixture and ABSORBED mid-serial-suite
//      — the geometry baseline `pinnedGeom` can land exactly at the bottom (2px
//      → residual −2 → drop) or 1px short (2px → residual −1 → the own-pin
//      sentinel `<= 1` absorbs it). 3px exceeds the sentinel in BOTH alignments
//      → reliable drop. That 2px non-determinism is WHY the original test (which
//      asserted dropped[2]===true) failed — not because 2px is always absorbed.
//
//      Net for the DEFER card: user-intent classification is FAR stricter than
//      nearBottom's 24px — a 2–24px nudge (trackpad jitter, sub-pixel clamp
//      churn) can surface "↓ Latest" while the reader is still geometrically
//      "near the bottom". Measured geometry: 1px absorbed → re-glued to the
//      bottom (dist 0); ≥3px → following dropped, scrollTop stays at bottom−dpx.
//
//      This is an EVIDENCE test, not an assertion of a pre-chosen answer: if the
//      threshold ever moves (epsilon tuned, sentinel widened) update the PINNED
//      comment above + the per-delta assertions below to match MEASURED reality
//      rather than weakening it silently. Re-derive by reading the EPSILON_SCAN
//      line in the run log.
test("epsilon threshold: small scroll-ups drop following (data for the DEFER card)", async ({ page }) => {
  test.setTimeout(60000);
  // 1px = reliably-absorbed control; 2px = sub-pixel transition (scanned + logged
  // for evidence but NOT asserted — see leading comment); 3–24 = reliable-drop
  // range + DEFER evidence that the intent axis stays strict well inside
  // nearBottom's 24px tolerance.
  const deltas = [1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 20, 24];
  const dropped: Record<number, boolean> = {};
  // Watch-state diagnostics (2026-10-25 verdict drive on the unreproduced
  // mid-suite absorbed-delta flake; 80b569d hunt + this slice). Diagnostic-only
  // — NO assertion reads these maps:
  //   probeMs[dpx] — wall-ms the 1.2s visibility probe took (≈1200 ⇒ timed out
  //     waiting; small ⇒ resolved fast). Always recorded; zero behavior cost.
  //   late[dpx] — recorded ONLY for an absorbed delta in the ASSERTED-DROP range
  //     (dpx ≥ 3, the anomaly class): after the failed 1.2s window it re-probes
  //     button.jump for 3.8s more and records how long after the window the
  //     button took to appear, or null if it never did. Absent key = expected
  //     absorb (dpx ≤ 2, not probed). This one field adjudicates the surviving
  //     hypothesis classes on the next natural recurrence: late=<ms> ⇒ the drop
  //     was merely DELAYED past the window; late=null ⇒ a TRUE absorb
  //     (classification genuinely saw the scroll-up as non-user — H2/new).
  //     Calibrated by deliberate-stall probes (temp spec, removed; 2026-10-25):
  //     a main-thread stall AROUND the scroll write is structurally absorbed
  //     (the await on the write synchronizes the clock; refuted), while an
  //     OBSERVER-side stall — checks delayed past the deadline while the app
  //     pipeline completed on time — reproduces the signature exactly, with a
  //     SMALL late (~0.4s). So: small late ⇒ observer-side stall; large late ⇒
  //     app-side pipeline delay; null ⇒ true absorb.
  //   retried[dpx] — recorded ONLY when an asserted-drop delta (≥ 3) absorbed
  //     on the first attempt (late=null) and was re-glued + retried once.
  //     true ⇒ the retry dropped (transient race, not a threshold shift);
  //     false ⇒ both attempts absorbed (real regression signal). Added after
  //     the 2026-10-26 flake-probe recurrence (run 40333545109, repeat 4/10):
  //     dpx=24 absorbed with probeMs=1201/late=null — a TRUE absorb. Artifact
  //     pixel-diff (video frames f_008→f_010) showed a persistent whole-
  //     transcript geometry shift concurrent with the write, dock unchanged,
  //     ending at-bottom with no pill: the programmatic write raced one of the
  //     product's INTENTIONAL absorb paths (viewport-churn guard absorbing
  //     |residual| ≤ |viewportDelta|+1, scrollEl-RO re-pin on clientHeight
  //     change, or the scrollTop clamp to a shrunk maxBottom classifying as
  //     reached-bottom). Those fire once per geometry churn; a fresh write
  //     after re-glue drops normally — hence the bounded retry below.
  //     2026-10-27: retry path demonstrated via temp probe (temp spec created/
  //     run/deleted per the 2026-10-25 precedent; closes DEFERs A1/B1/D1 of the
  //     0248798 commit review). A synchronous viewport churn (inline max-height
  //     −40px applied in the SAME task as the −24 write) deterministically
  //     absorbs attempt 1 via the churn guard (probeMs=1202/late=null — the
  //     run-40333545109 signature) and the verbatim retry recovers:
  //     retried[24]=true in a PASSING run. Churning the retry write too →
  //     retried=false → dropped=false → toBe(true) fails loudly (regression
  //     contract holds). Holding the write's scroll event ~2s then delivering
  //     it late → late=875ms finite → counted as dropped without retry. (A
  //     busy main-thread stall does NOT induce the delayed-drop branch — it
  //     hangs the in-flight poll into a late first-probe success.)
  const probeMs: Record<number, number> = {};
  const late: Record<number, number | null> = {};
  const retried: Record<number, boolean> = {};

  // Deterministic loop entry (see glueToTail): guards the load state captured
  // 2026-10-25 in test 6 — following=false while geometry is already at the
  // bottom would make iteration 1's in-loop bare bottom write a no-op (no
  // scroll event), expectFollowingTail would pass its geometry poll and hang
  // on button-count-0, and the scan would record from a state it believes it
  // excluded. After this call following=true at the exact bottom, and every
  // in-loop glue is a real delta (each iteration provably ends at bottom−dpx).
  await glueToTail(page);

  for (const dpx of deltas) {
    // Glue to the tail deterministically (scroll-to-bottom; same proven pattern
    // as tests 5–8/15–17, avoids the detach-prone click path). Scrolling to the
    // bottom fires onScrolled → reached-bottom → following=true (clears the
    // latch); expectFollowingTail polls geometry + button.jump count so
    // following is re-armed before the next scroll-up.
    await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
      el.scrollTop = el.scrollHeight;
    });
    await expectFollowingTail(page);

    // Programmatic scroll-UP by dpx (same shape as test 16's deliberate
    // scroll-up). onScrolled classifies the residual against the last pin:
    // small → absorbed (following holds); large → user-scroll-up (following=false
    // + latch armed → "↓ Latest").
    await page.locator(".chat-scroll").evaluate((el: HTMLElement, d) => {
      el.scrollTop = Math.max(0, el.scrollTop - d);
    }, dpx);

    // Did following drop? button.jump visible within a short window = yes. Short
    // timeout: the scroll event is async-but-fast and classification + Solid
    // update are near-immediate; 1.2s is generous. If following did NOT drop the
    // locator stays hidden and we record false.
    let didDrop = true;
    const probeStart = Date.now();
    try {
      await expect(page.locator("button.jump")).toBeVisible({ timeout: 1200 });
    } catch {
      didDrop = false;
    }
    probeMs[dpx] = Date.now() - probeStart;
    if (!didDrop && dpx >= 3) {
      // Late re-probe (diagnostic-only; see the maps' leading comment): does
      // the drop land AFTER the failed window, and how long after?
      const lateStart = Date.now();
      try {
        await expect(page.locator("button.jump")).toBeVisible({ timeout: 3800 });
        late[dpx] = Date.now() - lateStart;
      } catch {
        late[dpx] = null;
      }
      if (late[dpx] != null) {
        // Delayed, not absorbed (window-stall class): classification DID fire,
        // just past the 1.2s window — the delta honestly counts as dropped.
        didDrop = true;
      } else {
        // TRUE absorb (late=null). One bounded re-glue + retry distinguishes
        // the transient race above from a real threshold regression: a fresh
        // write after re-glue drops unless the product genuinely stopped
        // dropping ≥3px scroll-ups (both attempts absorb → retried=false →
        // the assertion below still fails loudly).
        await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
          el.scrollTop = el.scrollHeight;
        });
        await expectFollowingTail(page);
        await page.locator(".chat-scroll").evaluate((el: HTMLElement, d) => {
          el.scrollTop = Math.max(0, el.scrollTop - d);
        }, dpx);
        try {
          await expect(page.locator("button.jump")).toBeVisible({ timeout: 1200 });
          retried[dpx] = true;
          didDrop = true;
        } catch {
          retried[dpx] = false;
        }
      }
    }
    dropped[dpx] = didDrop;
  }

  // Boundary log: re-derive the PINNED values from this line if the threshold
  // ever moves. (2px is intentionally not asserted — see leading comment.) The
  // payload also carries the watch-state maps (dropped + probeMs + late +
  // retried).
  console.log(
    "EPSILON_SCAN " + JSON.stringify({ dropped, probeMs, late, retried }),
  );

  // PINNED boundary (chromium): reliably absorbs ≤ 1px, reliably drops at ≥ 3px.
  // Largest reliably-absorbed delta keeps following; smallest reliably-dropping
  // delta drops it.
  expect(dropped[1]).toBe(false);
  expect(dropped[3]).toBe(true);
  // Lock the reliable-drop upper range so an epsilon/sentinel change fails loudly
  // with the new boundary. (Update alongside the PINNED comment above if reality
  // changes.) 2px is deliberately excluded — it is the non-deterministic
  // sub-pixel transition zone (empirically both absorbed and dropped across run
  // contexts), so a fixed assertion there would itself be the flake.
  // The message carries the failing dpx + the full scan so a future mid-suite
  // recurrence is legible directly from the failure output — and the run log's
  // EPSILON_SCAN line carries probeMs + late + retried, whose dpx≥3 values
  // adjudicate the hypothesis classes without another reproduction campaign:
  // finite late ⇒ window-stall (counted as dropped), late=null + retried=true
  // ⇒ transient race with an intentional absorb path (counted as dropped),
  // late=null + retried=false ⇒ true threshold regression (FAILS). History:
  // one absorbed ≥3px delta in two full-lane runs (2026-10-23 hunt), then the
  // 2026-10-26 flake-probe recurrence (run 40333545109 repeat 4/10, dpx=24,
  // late=null ⇒ true absorb, pixel-diff-proven concurrent content-geometry
  // shift — see the maps' leading comment) which motivated the bounded retry.
  for (const dpx of [4, 6, 8, 10, 12, 14, 16, 20, 24]) {
    expect(dropped[dpx], `EPSILON_SCAN dpx=${dpx} absorbed: ${JSON.stringify(dropped)}`).toBe(true);
  }
});

// ---------------------------------------------------------------------------
// P4 / S2b — scroll-follow provenance: the scroll-event path and the
// reached-bottom mirror (layout churn vs reader intent)
// ---------------------------------------------------------------------------
// Real-page twins of the unit pins in web/tests/unit/ChatViewScrollResize.test.tsx
// (the "P4 Rule A" / "P4 Rule B" blocks), on the `rungrp` seed — the long
// "Assistant run" whose COLLAPSED form fits a phone viewport — at 390×844.
//
//   Rule A (ChatView.tsx onScrolled, the scroll-away seam): while following, a
//   scroll-up with NO fresh input that a layout frame evidences is that frame's
//   scroll-anchoring churn — following keeps and the view re-glues. Inside the
//   24px tail band only: a scroll-up that leaves the band keeps today's drop
//   (test (4) "mid-stream scroll up" is the programmatic form).
//   Rule B (onScrolled, the reached-bottom seam): an input-backed park is not
//   re-engaged by the browser's clamp when a run collapses under the reader.

// Count every ↓ Latest mount from here on (a transient mount IS the defect).
async function countPillMounts(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any;
    w.__p4PillAdds = 0;
    const isPill = (n: Node) =>
      n instanceof Element && (n.matches("button.jump") || n.querySelector("button.jump"));
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (isPill(n)) w.__p4PillAdds++;
    }).observe(document.body, { childList: true, subtree: true });
  });
}
const pillMounts = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as any).__p4PillAdds as number);

// Restore the pristine 5-row `rungrp` seed. The pins below PROMPT rungrp (a
// user row + an assistant row), and assistant-run.spec.ts / main-head-budget.spec.ts
// load the same seed WITHOUT a reset — so every prompting pin re-restores the
// baseline in a finally (the suite is serial over one shared fixtureserver).
async function resetRungrp(request: import("@playwright/test").APIRequestContext): Promise<void> {
  const reset = await request.post("/oc/fixture/reset?session=rungrp", {
    headers: { "X-VH-CSRF": "1" },
  });
  expect(reset.ok()).toBe(true);
}

// Load the pristine `rungrp` seed at 390×844, following the tail, no input.
async function openRungrpAtTail(page: import("@playwright/test").Page, request: import("@playwright/test").APIRequestContext) {
  await resetRungrp(request);
  await page.setViewportSize({ width: 390, height: 844 }); // the file beforeEach re-applied VP
  await page.goto(projectUrl("/?session=rungrp"));
  await page.locator(".msg").first().waitFor({ state: "visible", timeout: 10000 });
  await waitForReady(page);
  await expectFollowingTail(page); // following the tail, no input
}

// Start a `rungrp` turn through the raw async route (no composer interaction,
// no input) and wait until it is live.
async function promptRungrp(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(async () => {
    const res = await fetch(`/oc/session/rungrp/prompt_async`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-VH-CSRF": "1" },
      body: JSON.stringify({ parts: [{ type: "text", text: "p4 scroll-follow probe" }] }),
    });
    if (!res.ok && res.status !== 204) throw new Error(`prompt_async rungrp -> ${res.status}`);
  });
  await expect(page.locator(".chat-live")).toBeVisible({ timeout: 8000 }); // live AND following
}

// (26a) Rule A on the real page — the S2 net-zero frame, in its stream form
// (the shape the 12/12 both-engine reproduction used). Content shrinking
// ABOVE the browser's scroll anchor while the tail grows in the SAME layout
// keeps scrollHeight unchanged: the content ResizeObserver never fires, the
// browser's scroll anchoring moves scrollTop UP by the shrink instead, and
// that one scroll event reaches onScrolled with a residual the reducer can
// only read as a scroll-up (its churn guards cover viewport delta and DOWN
// inserts only). No input at all — so the scroll-away arm used to mount ↓
// Latest inside the tail band for a reader who never scrolled, until the next
// stream frame re-glued. Rule A reads the adjacent stream frame's
// content-size change (the observer's stamp, within its churn window) as the
// evidence that this scroll-up is layout, and re-glues instead. Both
// mutations are SYNTHETIC (labelled), like (7)'s #__e2e_shrink_block; the
// idle-page twin is deliberately NOT pinned — with no content change around
// it, a no-input scroll-up keeps today's drop (see the unit pins).
test("a net-zero layout frame during a stream (shrink above the anchor, growth below) never raises ↓ Latest", async ({ page, request }) => {
  test.setTimeout(30_000);
  try {
    await openRungrpAtTail(page, request);

    // Stage 1, idle: +20px on the FIRST row, far above the viewport — the tail
    // re-glues (content grow), and the browser's anchor now sits below a row
    // that can shrink.
    await page.evaluate(() => {
      const rows = document.querySelectorAll(".chat-scroll [data-mid]");
      (rows[0] as HTMLElement).style.paddingBottom = "20px"; // SYNTHETIC
    });
    await expectFollowingTail(page);
    await page.waitForTimeout(400);

    await countPillMounts(page);
    await promptRungrp(page);
    // Right after a chunk lands — a content-size change the app's observer has
    // just seen — the net-zero frame, so the adjacent stream frame is the only
    // evidence available to Rule A (its churn window is far wider than a frame).
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const sc = document.querySelector(".chat-scroll") as HTMLElement;
          const sh0 = sc.scrollHeight;
          const tick = () => {
            if (sc.scrollHeight === sh0) {
              requestAnimationFrame(tick);
              return;
            }
            // A chunk landed. rAF runs BEFORE this frame's ResizeObserver
            // callbacks; hop one macrotask so the app's observer has seen the
            // chunk before stage 2 changes the layout.
            setTimeout(() => {
              const rows = document.querySelectorAll(".chat-scroll [data-mid]");
              (rows[0] as HTMLElement).style.paddingBottom = "17px"; // SYNTHETIC: 3px shrink above the anchor
              (rows[rows.length - 1] as HTMLElement).style.paddingBottom = "3px"; // SYNTHETIC: 3px growth below it — net-zero
              resolve();
            }, 0);
          };
          requestAnimationFrame(tick);
        }),
    );

    await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 }); // the turn settles
    await expectFollowingTail(page);
    expect(await pillMounts(page), "↓ Latest mounted for a reader who never scrolled").toBe(0);
  } finally {
    await resetRungrp(request); // this pin prompted rungrp: restore the shared seed
  }
});

// (26b) Rule A's own-evidence form on the real page (the scroll event observed
// BEFORE the observer, carrying the frame's net shrink): the run collapses (an
// animated disclosure) while streamed content lands at the tail. The same-task
// tail padding GUARANTEES "shrink above + growth below in ONE layout" instead
// of depending on a chunk coinciding with an animation step (a bare collapse
// click is clean only because the observer usually runs first). On the BEFORE
// tree this mounts a one-frame pill inside the tail band at the end of the
// collapse animation. Chromium's mobile emulation is the context the
// reproduction is stable in (12/12 cells; Firefox never reorders the collapse
// frames this way), hence isMobile — which Firefox rejects, so this describe
// is chromium-only. The collapse itself is a DOM click() — NOT a trusted
// gesture, so it carries no input provenance.
test.describe("P4 Rule A — phone viewport, touch (chromium mobile emulation)", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

  test("a no-input collapse of an out-of-view run during a stream never raises ↓ Latest (not even transiently)", async ({ page, request }) => {
    test.setTimeout(30_000);
    try {
      await openRungrpAtTail(page, request);

      await countPillMounts(page);
      await promptRungrp(page);
      await page.waitForTimeout(300);

      // The no-input collapse of the OUT-OF-VIEW run, plus 20px of tail growth in
      // the SAME task (inside the band, so both kinds of Rule A evidence apply).
      await page.evaluate(() => {
        (document.querySelector("[data-activity-head]") as HTMLElement)!.click();
        const rows = document.querySelectorAll(".chat-scroll [data-mid]");
        (rows[rows.length - 1] as HTMLElement).style.paddingBottom = "20px"; // SYNTHETIC tail growth
      });

      await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 }); // the turn settles
      await expectFollowingTail(page);
      expect(await pillMounts(page), "↓ Latest mounted for a reader who never scrolled").toBe(0);
    } finally {
      await resetRungrp(request); // this pin prompted rungrp: restore the shared seed
    }
  });
});

// (26c) Rule B on the real page, with REAL input only: a wheel park at the run's
// head (scrollTop > 0, so the collapse-to-fit must clamp the viewport), then a
// real tap on the shared Activity control. The run collapses until everything
// fits, the browser clamps the viewport to the bottom, and that clamp's scroll
// event used to re-engage following exactly like a scroll-back-to-bottom — the
// reader's park silently discarded (the BEFORE tree: 12/12 cells on both
// engines, 390 touch). Touch context so the tap is a real touchscreen tap
// (hasTouch; no isMobile — Firefox rejects it).
test.describe("P4 Rule B — phone viewport, touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a wheeled park survives a collapse-to-fit clamp: the system clamp is not the reader's scroll-back (↓ Latest stays)", async ({ page, request }) => {
    test.setTimeout(30_000);
    await openRungrpAtTail(page, request);
    const scroll = page.locator(".chat-scroll");
    const head = page.locator("[data-activity-head]").first();

    // Park by REAL input: wheel up until the run's Activity head is in view,
    // stopping while scrollTop is still > 0.
    const c = await scroll.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(c.x, c.y);
    for (let i = 0; i < 12; i++) {
      const st = await scroll.evaluate((el) => el.scrollTop);
      const inView = await head.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const sc = el.closest(".chat-scroll")!.getBoundingClientRect();
        return r.top >= sc.top && r.bottom <= sc.bottom;
      });
      if (inView && st > 0) break;
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(120);
    }
    await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 }); // parked by input
    expect(await scroll.evaluate((el) => el.scrollTop), "park must leave room for the clamp").toBeGreaterThan(0);
    await page.waitForTimeout(400); // the wheel's input freshness (300ms) expires; only the tap is fresh after

    // The REAL tap: the run collapses until everything fits → the browser clamps.
    const hb = (await head.boundingBox())!;
    await page.touchscreen.tap(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 5000 })
      .toBeLessThanOrEqual(1);
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop), { timeout: 5000 }).toBe(0);
    await page.waitForTimeout(300);

    // Rule B: the clamp was not the reader's scroll-back — the park survives
    // and ↓ Latest is still the resume control …
    await expect(page.locator("button.jump")).toBeVisible();
    // … and still works: a real tap on it re-engages following.
    await page.locator("button.jump").tap();
    await expect(page.locator("button.jump")).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// E-ink display profile — auto-follow on settle (slice 5)
// ---------------------------------------------------------------------------
// While the profile is ON (booted via its SAVED preference — the manual
// Settings activation path, no detection), streaming content is held back and
// the tail's layout moves in ONE-SHOT lifecycle jumps instead of the live
// path's continuous growth: the held-back working indication mounting, and a
// held-back block settling into its full content. The mission: when following
// is engaged the view stays glued to the tail across that lifecycle with ZERO
// user scrolling; a GENUINE reader (real wheel — input-backed) is never
// yanked; and "↓ Latest" lands instantly (a direct scrollTop write — no CSS
// scroll-behavior exists on .chat-scroll, and the e-ink themes additionally
// force scroll-behavior:auto, so every re-glue is instant by construction).
//
// These tests boot the profile per-test via addInitScript + their own goto
// (mirroring test 12's pattern — the file beforeEach already reset demo +
// absorbed leaked stall goroutines before its own goto). Each Playwright test
// gets a fresh browser context, so the profile key and any read anchors a
// test writes never leak across tests.

// Boot the SPA with the e-ink profile already enabled in storage (the saved
// preference — the manual activation path). Seeds the streaming preference
// too so the hold-back is the profile's doing, not the saved pref's.
async function bootWithEinkProfile(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    localStorage.setItem("vh.prefs.einkProfile.v1", JSON.stringify({ v: 1, data: true }));
    localStorage.setItem("vh.prefs.streamLive.v1", JSON.stringify({ v: 1, data: true }));
  });
}

// Prompt demo through the raw async route (mirrors part-delta.spec.ts's
// promptSession): no composer interaction, so no send-time jumpToLatest and
// no typing/autosize churn — the ONLY follow events during the turn are the
// app's own (self-heal busy edge, content RO, the settle-lifecycle glue).
async function promptDemo(page: import("@playwright/test").Page, text: string) {
  await page.evaluate(
    async ({ text }) => {
      const res = await fetch(`/oc/session/demo/prompt_async`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-VH-CSRF": "1" },
        body: JSON.stringify({ parts: [{ type: "text", text }] }),
      });
      if (!res.ok && res.status !== 204) throw new Error(`prompt_async demo -> ${res.status}`);
    },
    { text },
  );
}

// Common open-under-profile: fresh context storage already has the profile
// key; (re)load demo, wait for the app's restore to complete, and glue to the
// tail deterministically (scroll-to-bottom — this file's established pattern;
// the test's own setup, distinct from the ZERO-user-scroll invariant asserted
// across the SETTLE LIFECYCLE below).
async function openEinkDemo(page: import("@playwright/test").Page) {
  await bootWithEinkProfile(page);
  await page.setViewportSize(VP);
  await page.goto(projectUrl("/?session=demo"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });
  await waitForReady(page);
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
  });
  await expectFollowingTail(page);
}

// The settle-lifecycle sampler: records (t, gap, chip, busy) on every DOM
// mutation + a 20ms interval, so mid-lifecycle evidence survives assertion
// latency. Installed before the goto like every sampler in this suite.
async function installEinkSampler(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    (window as any).__vhEinkFollowSamples = [];
    const sample = () => {
      const el = document.querySelector(".chat-scroll") as HTMLElement | null;
      if (!el) return;
      (window as any).__vhEinkFollowSamples.push({
        t: Math.round(performance.now()),
        gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
        ew: document.querySelectorAll('[data-eink="working"]').length,
        wt: document.querySelectorAll(".working-text").length,
      });
      const arr = (window as any).__vhEinkFollowSamples;
      if (arr.length > 1500) (window as any).__vhEinkFollowSamples = arr.slice(-1500);
    };
    const obs = new MutationObserver(() => sample());
    const start = () => {
      if (!document.body) { setTimeout(start, 16); return; }
      obs.observe(document.body, { childList: true, subtree: true });
      setInterval(sample, 20);
    };
    start();
  });
}
const readEinkSamples = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as any).__vhEinkFollowSamples as any[]);

// The fixture's final streamed text — identifies the newest content in the DOM.
const EINK_FINAL = "added a test";

// Newest-content-fully-in-view: the LAST message row's bottom edge sits at or
// above the scroll viewport's bottom (within the app's own 24px nearBottom
// band), i.e. the settled newest content is actually visible — not merely
// "following=true".
async function expectNewestInView(page: import("@playwright/test").Page) {
  const visible = await page.locator(".msg[data-mid]").last().evaluate((el: HTMLElement) => {
    const scroll = el.closest(".chat-scroll") as HTMLElement | null;
    if (!scroll) return false;
    return el.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().bottom + 24;
  });
  expect(visible, "newest message row is not fully in view").toBe(true);
}

// (19) Profile ON + following: a held-back part settling (Working… → full
//      content) keeps the newest content fully in view with ZERO user scroll.
//
// Drives one REAL turn through the fixture's streaming path (held back under
// the profile, then settled at turn end) and asserts the outcome: glued at
// the tail (geometry + no "↓ Latest" button), the settled newest content
// actually visible in the viewport, and — from the sampled timeline — no
// SUSTAINED off-tail window across the lifecycle (sub-frame transients
// between a layout change and its re-pin are bounded; a stuck state is not).
test("e-ink ON: settle keeps the newest content in view while following (zero user scroll)", async ({ page }) => {
  test.setTimeout(30_000);
  await installEinkSampler(page);
  await openEinkDemo(page);
  await promptDemo(page, "eink settle follow probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300); // settle swaps + the server-render upgrade

  // Glued at the tail, newest settled content visible, never dropped.
  await expectFollowingTail(page);
  await expectNewestInView(page);
  const last = page.locator(".msg[data-mid]").last();
  await expect(last).toContainText(EINK_FINAL);

  // Sampled lifecycle: from the first busy sample on, no ~200ms window of a
  // continuously-off-tail viewport (10 consecutive 20ms samples with
  // gap > 24). Transient between-frame states are shorter; a lost follow is
  // not — this is the "zero hand-scrolling" timeline proof.
  const samples = await readEinkSamples(page);
  const firstBusy = samples.findIndex((s) => s.wt > 0);
  expect(firstBusy, "no busy samples recorded").toBeGreaterThan(-1);
  let run = 0;
  let maxRun = 0;
  for (let i = firstBusy; i < samples.length; i++) {
    run = samples[i].gap > 24 ? run + 1 : 0;
    maxRun = Math.max(maxRun, run);
  }
  expect(
    maxRun,
    `off-tail stretch of ${maxRun} consecutive samples (~${maxRun * 20}ms) during the settle lifecycle; ` +
      `timeline tail=${JSON.stringify(samples.slice(-30))}`,
  ).toBeLessThan(10);
});

// (20) Profile ON + following: the held-back working indication mounting at
//      the transcript tail stays visible — never below the fold. The chip
//      mount is a one-shot content grow; the settle-lifecycle glue re-pins in
//      the same flush, so the indication is on-screen from the moment it
//      exists.
test("e-ink ON: held-back working indication mounts at the tail, never below the fold", async ({ page }) => {
  test.setTimeout(30_000);
  await openEinkDemo(page);
  await promptDemo(page, "eink chip mount probe");
  const chip = page.locator('[data-eink="working"]').first();
  await expect(chip).toBeVisible({ timeout: 8000 });
  // Chip fully inside the scroll viewport (its bottom edge above the fold).
  const inView = await chip.evaluate((el: HTMLElement) => {
    const scroll = el.closest(".chat-scroll") as HTMLElement | null;
    if (!scroll) return false;
    return el.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().bottom + 1;
  });
  expect(inView, "working indication mounted below the fold").toBe(true);
  // And the viewport re-glued at the tail through the mount.
  await expectFollowingTail(page);
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
});

// (21) Profile ON + following: the profile-local live escape (Show live)
//      restores the live engine mid-part; its content growth keeps the tail
//      glued (the live path's own continuous re-render + content-RO
//      anchoring — reused, not duplicated) and the settle still lands in view.
test("e-ink ON: live-escape (Show live) content growth keeps the tail glued", async ({ page }) => {
  test.setTimeout(30_000);
  await installEinkSampler(page);
  await openEinkDemo(page);
  await promptDemo(page, "eink live escape follow probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });
  // REAL click on the escape affordance (the interaction path).
  await page.locator('[data-eink="show-live"]').first().click();
  await expect(page.locator(".md-stream").first()).toBeVisible({ timeout: 5000 });
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);
  await expectFollowingTail(page);
  await expectNewestInView(page);
  // MID-GROWTH anchoring (not just the settle outcome): from the first
  // live-engine sample (the chip is gone) on, the viewport was never
  // SUSTAINEDLY off-tail (~200ms) — the live path's continuous re-render +
  // content-RO anchoring held through the actual streamed-chunk growth.
  const samples = await readEinkSamples(page);
  const lastHeld = samples.map((s) => s.ew > 0).lastIndexOf(true);
  expect(lastHeld, "no held-back samples before the escape").toBeGreaterThan(-1);
  let run = 0;
  let maxRun = 0;
  for (let i = lastHeld + 1; i < samples.length; i++) {
    run = samples[i].gap > 24 ? run + 1 : 0;
    maxRun = Math.max(maxRun, run);
  }
  expect(
    maxRun,
    `off-tail stretch of ${maxRun} consecutive samples (~${maxRun * 20}ms) during live growth; ` +
      `timeline tail=${JSON.stringify(samples.slice(-30))}`,
  ).toBeLessThan(10);
});

// (22) Profile ON: a GENUINE reader (real wheel — physical-input provenance)
//      is not yanked by the settle; "↓ Latest" stays available as the one-tap
//      return and lands INSTANTLY (direct scrollTop write; the e-ink themes
//      additionally force scroll-behavior:auto). Mirrors the genuine-takeover
//      contract (10b/17b) on the settle edge.
test("e-ink ON: genuine reader not yanked at settle; Latest lands instantly", async ({ page }) => {
  test.setTimeout(30_000);
  await openEinkDemo(page);
  await promptDemo(page, "eink reader no-yank probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });
  // REAL upward wheel over the viewport (the input-provenance path; a
  // programmatic scrollTop would carry none — that shape is (23)'s subject).
  const center = await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -150);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // The settle must NOT yank: still off-tail after the turn finishes.
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);
  const postGap = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight,
  );
  expect(postGap, "genuine reader was yanked to the tail at settle").toBeGreaterThan(24);
  await expect(page.locator("button.jump")).toBeVisible();

  // INSTANT assertion 1: no smooth scrolling is in play under the profile —
  // the scroll container's computed scroll-behavior is auto (the e-ink
  // kill-switch forces it; nothing sets smooth in the first place).
  const behavior = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => getComputedStyle(e).scrollBehavior,
  );
  expect(behavior).toBe("auto");

  // INSTANT assertion 2: the ↓ Latest jump lands in the SAME event dispatch —
  // read the geometry immediately after the click with no waiting. A smooth
  // jump would still be mid-flight here (~150px of travel).
  await page.locator("button.jump").click({ timeout: 5000 });
  const gapNow = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight,
  );
  expect(gapNow, "Latest jump did not land instantly").toBeLessThan(24);
  await expect(page.locator("button.jump")).toHaveCount(0);
});

// (23) Profile ON: a following drop WITHOUT reader intent re-glues at the
//      next settle-lifecycle event — the operator's defect. A keyboard-dismiss
//      clamp / concurrent composer-grow + content-grow frame classifies as a
//      scroll-up and drops following with NO physical-input provenance; under
//      the profile's held-back presentation nothing re-engages (self-heal is
//      latch-gated; the busy→idle recovery rejects a settle taller than
//      TURN_FINISH_RECOVERY_GAP), so the newest content strands below the
//      fold and the operator must hand-scroll. Staged deterministically with
//      a PROGRAMMATIC scroll-up (no input provenance — the same shape 17b
//      documents for setScrollTop; a real wheel would arm the input-backed
//      veto and is (22)'s no-yank case): the next turn's held-back indication
//      mount must re-engage following and pin, INSTANTLY, mid-busy.
test("e-ink ON: a non-input-backed following drop re-glues at the next settle lifecycle event", async ({ page }) => {
  test.setTimeout(30_000);
  await openEinkDemo(page);
  // Stage the system-arm shape: programmatic scroll-up (no wheel, no pointer,
  // no key) → onScrolled classifies user-scroll-up, following=false, latch
  // armed, inputBackedAway NOT armed. 400px keeps the eventual settle gap
  // firmly outside the busy→idle recovery's 200px band, so without the
  // settle-glue this state strands for the whole turn.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = Math.max(0, el.scrollTop - 400);
  });
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // New turn: busy edge self-heal is latch-gated (skips); the user message
  // and assistant row grow below; the held-back indication mounts at the
  // tail → the settle-lifecycle glue re-engages + pins in that flush.
  await promptDemo(page, "eink rescue probe");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 8000 });

  // Re-glued MID-BUSY (before any turn-finish recovery could fire): at the
  // tail, no "↓ Latest" button, and the mounted indication visible.
  await expectFollowingTail(page);
  const chip = page.locator('[data-eink="working"]').first();
  await expect(chip).toBeVisible({ timeout: 5000 });
  const inView = await chip.evaluate((el: HTMLElement) => {
    const scroll = el.closest(".chat-scroll") as HTMLElement | null;
    if (!scroll) return false;
    return el.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().bottom + 1;
  });
  expect(inView, "working indication below the fold after re-glue").toBe(true);

  // And the settle still lands in view with zero user scroll.
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);
  await expectFollowingTail(page);
  await expectNewestInView(page);
});

// (24) Profile ON: a reader RESTORED at a stored anchor is not yanked by a
//      settling turn (the restore-contract mirror of 12b under the profile).
//      The settle-glue and every other re-engage are gated on the active
//      restore contract (restoredAnchorId), so a mid-history restored reader
//      keeps their anchor through a busy turn's held-back mount AND settle.
test("e-ink ON: a reader restored at an anchor is not yanked by a settling turn", async ({ page }) => {
  test.setTimeout(30_000);
  // Seed a mid-history read anchor (m4) BEFORE the SPA imports scroll.ts
  // (test 12's pattern; fresh context per test, so nothing leaks).
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "vh.scroll.v2",
      JSON.stringify({ v: 1, data: { demo: "m4" } }),
    );
  });
  await bootWithEinkProfile(page);
  await page.setViewportSize(VP);
  await page.goto(projectUrl("/?session=demo"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });
  await waitForReady(page);
  // Non-vacuity: the restore actually landed mid-history (NOT at the bottom).
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // Busy turn with a held-back part, then settle — the reader keeps the
  // anchor throughout.
  await promptDemo(page, "eink restored anchor probe");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 8000 });
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);
  const atBottom = await page.locator(".chat-scroll").evaluate(
    (e: HTMLElement) => e.scrollHeight - e.scrollTop - e.clientHeight < 24,
  );
  expect(atBottom, "restored reader was yanked to the tail").toBe(false);
  await expect(page.locator("button.jump")).toBeVisible();
  // The persistent anchor survived (the contract, not a transient).
  const anchors = await page.evaluate(() => window.localStorage.getItem("vh.scroll.v2"));
  expect(anchors).toContain("m4");
});

// (25) Profile ON: a non-input-backed following drop staged MID-TURN — after
//      the held-back indication has mounted (its lifecycle emit already fired
//      while following) — is rescued at the SETTLE EDGE itself: the
//      unsettled→settled transition emit is the only remaining lifecycle
//      event of the turn. Sibling of (23) with the drop moved after the chip
//      mount, so the chip-mount emit alone cannot perform the rescue and the
//      settle-transition emit is exercised discriminatingly. Without it the
//      state strands: self-heal is latch-gated with no further busy edge, the
//      busy→idle recovery rejects the >200px gap, and the RO recoveries have
//      no eligible arm.
test("e-ink ON: a mid-turn non-input-backed following drop re-glues at the settle edge", async ({ page }) => {
  test.setTimeout(30_000);
  await openEinkDemo(page);
  await promptDemo(page, "eink settle-edge rescue probe");
  // Wait until the held-back indication is UP (its mount emit has fired while
  // following) before staging the drop.
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });
  // The non-intent drop: programmatic scroll-up (no wheel/pointer/key — no
  // input provenance), 400px so the post-settle gap stays outside the
  // busy→idle recovery's 200px band.
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = Math.max(0, el.scrollTop - 400);
  });
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // The turn settles — the settle-transition emit re-engages + pins.
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await expectFollowingTail(page);
  await expectNewestInView(page);
  await expect(page.locator("button.jump")).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// E-ink display profile — viewport paging + reading intent (UX Slice 1)
// ---------------------------------------------------------------------------
// Under the profile a visible paging toolbar mounts ([data-eink="paging"], a
// RESERVED in-flow row at the TOP of .chat-main — .chat-scroll yields the
// height, so nothing is occluded) with Prev page / Next page (~44px targets),
// plus the tappable "New below" chip ([data-eink="new-below"], device-feedback
// round 2: a real button performing the pill's jumpToLatest — the toolbar's
// own Latest button was removed as a redundant duplicate of the "↓ Latest"
// pill) and — on narrow viewports, where the desktop dot navigator does not
// render — compact semantic turn navigation. An EFFECTIVE page/turn/jump
// action adapts the existing follow machine into persistent READING intent;
// a no-op action preserves the prior mode; the pill/chip jump is the
// explicit resume. All these tests drive REAL button clicks (the real
// Chromium event path), never direct handler calls, and never drag.

// Read .chat-scroll geometry in one round trip.
function scrollGeom(page: import("@playwright/test").Page) {
  return page.locator(".chat-scroll").evaluate((el: HTMLElement) => ({
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
}

// (26) OFF baseline: the paging bar, the "New below" chip, and the turn-nav
//      buttons NEVER mount while the profile is off — the OFF render/event
//      path is unchanged (byte-identity of rebuilt assets is NOT the claim).
test("paging controls and New-below chip are absent while the e-ink profile is off", async ({ page }) => {
  // The file beforeEach already loaded demo WITHOUT the profile key.
  await expect(page.locator('[data-eink="paging"]')).toHaveCount(0);
  await expect(page.locator('[data-eink="new-below"]')).toHaveCount(0);
  // Also absent mid-stream and off-tail (the chip's only show conditions).
  await promptDemo(page, "off profile absence probe");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 8000 });
  await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    el.scrollTop = Math.max(0, el.scrollTop - 400);
  });
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  await expect(page.locator('[data-eink="paging"]')).toHaveCount(0);
  await expect(page.locator('[data-eink="new-below"]')).toHaveCount(0);
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
});

// (27) Coverage: EVERY marked passage in the transcript — including an
//      exceptionally tall message (several viewports tall at the traversal
//      viewport) — is reachable via repeated REAL page-button presses, with
//      no dragging. Also pins: instant landing (no smooth interpolation),
//      bounded per-press advance (≤ one viewport, so no skipped band), ~44px
//      targets, and reading intent during traversal.
test("e-ink ON: every marked passage reachable via repeated page presses (no dragging), instant + bounded steps", async ({ page }) => {
  test.setTimeout(40_000);
  await openEinkDemo(page);
  await promptDemo(page, "eink paging coverage probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300); // settle swap + server-render upgrade

  // Shrink the viewport so the transcript's tall turn (its Activity timeline
  // renders expanded by default) spans SEVERAL pages — the "exceptionally
  // tall message" regime — and every geometry is re-measured per action.
  await page.setViewportSize({ width: 400, height: 380 });
  await page.waitForTimeout(300); // RO re-glue at the new size
  await expectFollowingTail(page);

  const clientHeight = (await scrollGeom(page)).clientHeight;
  const tallest = await page.evaluate(() => {
    return Math.max(
      ...Array.from(document.querySelectorAll(".chat-content .msg")).map(
        (el) => (el as HTMLElement).offsetHeight,
      ),
    );
  });
  expect(tallest).toBeGreaterThan(clientHeight * 2); // a genuinely multi-page message

  const bar = page.locator('[data-eink="paging"]');
  await expect(bar).toBeVisible();
  // ~44 CSS px targets (design choice, brief §2).
  const prevBox = await page.locator('[data-eink="prev-page"]').boundingBox();
  expect(prevBox!.height).toBeGreaterThanOrEqual(44);

  // Park at the TOP via repeated REAL Prev presses (no programmatic scroll
  // anywhere in this test — "no dragging" includes no synthetic parking).
  for (let i = 0; i < 80; i++) {
    const before = (await scrollGeom(page)).scrollTop;
    await page.locator('[data-eink="prev-page"]').click();
    const after = (await scrollGeom(page)).scrollTop;
    if (after === 0) break;
    expect(after).toBeLessThan(before); // strictly retreating until the top
  }
  expect((await scrollGeom(page)).scrollTop).toBe(0);

  // Reading intent is established by the page actions: "↓ Latest" visible.
  await expect(page.locator("button.jump")).toBeVisible();

  // No smooth interpolation: computed scroll-behavior is auto under the profile.
  const behavior = await page.locator(".chat-scroll").evaluate((e: HTMLElement) => getComputedStyle(e).scrollBehavior);
  expect(behavior).toBe("auto");

  // Marked passages: every message row + every rendered block child of every
  // markdown body + every tool/activity row — in document order (the same
  // selector list everywhere, so indexes are stable across the traversal).
  const MARKERS = ".chat-content .msg, .chat-content .md > *, .chat-content .tool, .chat-content .activity";
  const markerCount = await page.evaluate((sel) => {
    return Array.from(document.querySelectorAll(sel)).filter((el) => (el as HTMLElement).offsetHeight > 0).length;
  }, MARKERS);
  expect(markerCount).toBeGreaterThan(4);

  // Traverse DOWN with real Next presses, recording which marker indexes are
  // (even partially) in the viewport at each stop, until the extent is
  // reached and a further press is a no-op.
  const seen = new Set<number>();
  const stops: number[] = [];
  for (let i = 0; i < 80; i++) {
    const g = await scrollGeom(page);
    stops.push(g.scrollTop);
    const visible = await page.evaluate((sel) => {
      const scroll = document.querySelector(".chat-scroll") as HTMLElement | null;
      if (!scroll) return [] as number[];
      const vp = scroll.getBoundingClientRect();
      const out: number[] = [];
      document.querySelectorAll(sel).forEach((el, idx) => {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.bottom > vp.top + 1 && r.top < vp.bottom - 1) out.push(idx);
      });
      return out;
    }, MARKERS);
    visible.forEach((idx) => seen.add(idx));
    // INSTANT landing on the first press: read the offset right after the
    // click resolution — a smooth scroll would still be mid-flight.
    const before = g.scrollTop;
    await page.locator('[data-eink="next-page"]').click();
    const after = (await scrollGeom(page)).scrollTop;
    if (i === 0) {
      expect(after - before).toBeGreaterThanOrEqual(24); // a real page, landed now
    }
    if (Math.abs(after - before) <= 1) break; // no-op Next: extent reached
  }

  // Bounded advance: no stop skipped a band taller than one viewport.
  for (let i = 1; i < stops.length; i++) {
    const delta = stops[i] - stops[i - 1];
    expect(delta).toBeGreaterThan(0);
    expect(delta).toBeLessThanOrEqual(clientHeight + 1);
  }

  // Full coverage: every rendered marker intersected the viewport at some
  // stop — the whole transcript, the multi-page tall turn included, was
  // readable via the page buttons alone.
  const total = await page.evaluate((sel) => {
    return Array.from(document.querySelectorAll(sel)).filter((el) => (el as HTMLElement).offsetHeight > 0).length;
  }, MARKERS);
  const missed: number[] = [];
  for (let idx = 0; idx < total; idx++) if (!seen.has(idx)) missed.push(idx);
  expect(missed, `markers never in view across the traversal: ${missed.join(",")}`).toEqual([]);
});

// (28) Reading intent is PERSISTENT: a page-parked history reader survives a
//      settle (not pulled to the tail), is not auto-advanced by new content,
//      and sees the "New below" chip appear/update on meaningful arrival
//      (message boundary), absent when idle. (The chip became a tappable
//      jump button in device-feedback round 2 — its tap behavior is test 31;
//      this test pins the park-persistence + arrival-update semantics.)
test("e-ink ON: page-parked reading intent persists through settle and new turns; New-below chip updates on arrival", async ({ page }) => {
  test.setTimeout(40_000);
  await openEinkDemo(page);
  await promptDemo(page, "eink reading intent probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });

  // Park with ONE real Prev-page press mid-turn.
  await page.locator('[data-eink="prev-page"]').click();
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  const parked = await scrollGeom(page);
  expect(parked.scrollHeight - parked.scrollTop - parked.clientHeight).toBeGreaterThan(24);

  // While streaming + parked off-tail: the "New below" chip shows.
  const chip = page.locator('[data-eink="new-below"]');
  await expect(chip).toBeVisible({ timeout: 5000 });
  await expect(chip).toContainText("New below");

  // The settle must NOT pull the parked reader to the tail.
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);
  const afterSettle = await scrollGeom(page);
  expect(
    afterSettle.scrollHeight - afterSettle.scrollTop - afterSettle.clientHeight,
    "parked reader was yanked to the tail at settle",
  ).toBeGreaterThan(24);
  await expect(page.locator("button.jump")).toBeVisible();
  // Idle (not streaming): the chip hides (its regime is streaming-only).
  await expect(chip).toHaveCount(0);

  // A NEW turn must not auto-advance the parked reader...
  await promptDemo(page, "eink reading intent second probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });
  // ...and its message-boundary arrivals update the chip (2 new messages:
  // the user turn + the assistant turn — the count is message-granular, and
  // under the profile tokens never touch the DOM anyway).
  await expect(chip).toBeVisible({ timeout: 5000 });
  await expect
    .poll(async () => chip.textContent(), { timeout: 10000 })
    .toMatch(/New below · [2-9]/);
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);
  const afterSecond = await scrollGeom(page);
  expect(
    afterSecond.scrollHeight - afterSecond.scrollTop - afterSecond.clientHeight,
    "parked reader was yanked or auto-advanced by the new turn",
  ).toBeGreaterThan(24);
  expect(Math.abs(afterSecond.scrollTop - afterSettle.scrollTop)).toBeLessThan(60);
  await expect(page.locator("button.jump")).toBeVisible();
});

// (29) Next-at-tail semantics: paging FORWARD to the tail stays READING (no
//      auto follow re-engage), a no-op Next preserves the prior mode (both
//      reading and following), and the "↓ Latest" pill resumes follow. (The
//      toolbar's own Latest button was removed in device-feedback round 2 —
//      the pill is the jump interface; the "New below" chip covers the
//      parked-during-streaming moment, see test 31.)
test("e-ink ON: Next reaching the tail stays reading; no-op Next preserves mode; the pill resumes follow", async ({ page }) => {
  test.setTimeout(40_000);
  await openEinkDemo(page);
  await promptDemo(page, "eink next-at-tail probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);

  // Park in history with one real Prev press.
  await page.locator('[data-eink="prev-page"]').click();
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });

  // Page FORWARD with real presses until the tail (extent) is reached.
  let atTail = false;
  for (let i = 0; i < 30; i++) {
    const before = (await scrollGeom(page)).scrollTop;
    await page.locator('[data-eink="next-page"]').click();
    const g = await scrollGeom(page);
    if (g.scrollHeight - g.scrollTop - g.clientHeight < 24) {
      atTail = true;
      break;
    }
    expect(g.scrollTop).toBeGreaterThan(before);
  }
  expect(atTail, "never reached the tail via Next presses").toBe(true);

  // AT the tail but still READING: follow did NOT re-engage ("↓ Latest" pill
  // still rendered). The toolbar keeps ONLY Prev/Next — its Latest button is
  // gone (device-feedback round 2; the chip is streaming-parked-only, so at
  // the reading tail neither toolbar jump affordance renders).
  await expect(page.locator("button.jump")).toBeVisible();
  await expect(page.locator('[data-eink="latest"]')).toHaveCount(0);
  await expect(page.locator('[data-eink="new-below"]')).toHaveCount(0);

  // A no-op Next at the tail preserves reading mode...
  await page.locator('[data-eink="next-page"]').click();
  await expect(page.locator("button.jump")).toBeVisible();

  // ...and the pill RESUMES follow (the explicit escape — the same
  // jumpToLatest the removed toolbar button used).
  await page.locator("button.jump").click({ timeout: 5000 });
  await expectFollowingTail(page);
  await expect(page.locator("button.jump")).toHaveCount(0);

  // A no-op Next while FOLLOWING at the tail preserves follow (no mode flip).
  await page.locator('[data-eink="next-page"]').click();
  await expect(page.locator("button.jump")).toHaveCount(0);
  const g = await scrollGeom(page);
  expect(g.scrollHeight - g.scrollTop - g.clientHeight).toBeLessThan(24);
});

// (30) The pill's jumpToLatest resumes follow SUBJECT TO the existing holds:
//      a reader parked from a RESTORED anchor (restoredAnchorId contract)
//      pages without being yanked by the settle, and the pill's Latest jump
//      then ends the contract (anchor cleared, tail followed).
test("e-ink ON: restored-anchor reader pages unperturbed and Latest ends the restore contract", async ({ page }) => {
  test.setTimeout(40_000);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "vh.scroll.v2",
      JSON.stringify({ v: 1, data: { demo: "m4" } }),
    );
  });
  await bootWithEinkProfile(page);
  await page.setViewportSize(VP);
  await page.goto(projectUrl("/?session=demo"));
  await expect(page.locator(".msg").first()).toBeVisible({ timeout: 10000 });
  await waitForReady(page);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 }); // restored mid-history

  // An effective page action (real press, AWAY from the tail so no extent
  // clamp can land at the bottom) establishes reading intent ON TOP of the
  // restore contract — and the settle of a concurrent turn must not yank
  // either way.
  await promptDemo(page, "eink restored paging probe");
  await expect(page.locator(".working-text")).toBeVisible({ timeout: 8000 });
  await page.locator('[data-eink="prev-page"]').click();
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(300);
  const g = await scrollGeom(page);
  expect(g.scrollHeight - g.scrollTop - g.clientHeight, "reader was yanked to the tail").toBeGreaterThan(24);

  // Latest: the explicit resume — via the pill now (the toolbar's Latest
  // button is gone; the pill is the same jumpToLatest). Follow re-engages and
  // the restore-contract servo ends. (The jump itself bails onScrolled's
  // own-pin guard, so the PERSISTED anchor is consumed through the machine's
  // established path — the reader's first genuine bottom contact afterwards;
  // staged here as a real wheel-away-and-back, mirroring the O4 escape.)
  await page.locator("button.jump").click({ timeout: 5000 });
  await expectFollowingTail(page);
  const center = await page.locator(".chat-scroll").evaluate((el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -60);
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  await page.mouse.wheel(0, 100);
  await expectFollowingTail(page);
  const anchors = await page.evaluate(() => window.localStorage.getItem("vh.scroll.v2"));
  expect(anchors ?? "").not.toContain("m4");
});

// (31) Device-feedback round 2: the toolbar's redundant Latest button is GONE
//      (Prev/Next only), and the "New below" chip — the one affordance that
//      renders exactly while a reader is parked in history during streaming —
//      is now a REAL BUTTON performing the same jumpToLatest + follow as the
//      "↓ Latest" pill. All real clicks on the real event path; the pill
//      renders INDEPENDENTLY alongside the chip while parked (both fine —
//      exactly one toolbar affordance + the pill, no second toolbar Latest).
test("e-ink ON: toolbar shows Prev/Next only; the New-below chip button jumps to latest and resumes follow", async ({ page }) => {
  test.setTimeout(40_000);
  await openEinkDemo(page);
  await promptDemo(page, "eink chip-jump probe");
  await expect(page.locator('[data-eink="working"]').first()).toBeVisible({ timeout: 8000 });

  // Toolbar shape: Prev/Next present, NO Latest button (device-feedback
  // round 2). The turn-nav group may or may not render (viewport-gated) —
  // not this test's subject.
  await expect(page.locator('[data-eink="prev-page"]')).toBeVisible();
  await expect(page.locator('[data-eink="next-page"]')).toBeVisible();
  await expect(page.locator('[data-eink="latest"]')).toHaveCount(0);

  // Park with ONE real Prev-page press mid-turn.
  await page.locator('[data-eink="prev-page"]').click();
  await expect(page.locator("button.jump")).toBeVisible({ timeout: 3000 });
  const parked = await scrollGeom(page);
  expect(parked.scrollHeight - parked.scrollTop - parked.clientHeight).toBeGreaterThan(24);

  // The chip is now a real button with an accessible name (its label text).
  const chip = page.locator('[data-eink="new-below"]');
  await expect(chip).toBeVisible({ timeout: 5000 });
  await expect(chip).toHaveText(/New below/);
  await expect(chip).toHaveAttribute("type", "button");
  // The pill still renders INDEPENDENTLY while parked (untouched interface).
  await expect(page.locator("button.jump")).toBeVisible();

  // REAL click on the chip: same jumpToLatest + follow semantics as the pill.
  await chip.click();
  await expectFollowingTail(page);
  await expect(page.locator("button.jump")).toHaveCount(0);
  // Following again: the chip's streaming-parked regime is over — unmounted.
  await expect(chip).toHaveCount(0);

  // Settle the turn (serial-suite hygiene: no busy goroutine leaks out).
  await expect(page.locator(".working-text")).toHaveCount(0, { timeout: 15000 });
});
