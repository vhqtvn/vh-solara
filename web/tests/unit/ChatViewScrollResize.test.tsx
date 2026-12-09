// @vitest-environment jsdom
//
// P1-WEB-042 characterization: the scrollEl ResizeObserver's
// `else if (nearBottom())` re-engagement branch in ChatView's second onMount
// (ChatView.tsx ~L1098-1125 — the scrollEl RO; the branch itself is ~L1117-1121).
//
// ChatView registers two ResizeObservers in onMount:
//   1. contentEl RO — drives maybeRestore (scroll-position restore) + the
//      content-grow auto-follow path.
//   2. scrollEl RO  — re-glues to the bottom on viewport resize. Its body:
//        if (!scrollEl || !ready()) return;
//        if (following()) pin();
//        else {
//          if (!nearBottom()) return;                 // (1) NOW at bottom (24px)
//          const prevGap = ...;                        // pre-resize pinnedGeom gap
//          if (prevGap < RECOVERY_TAIL_GAP) {          // (2) WAS near the tail
//            setFollowing(true); setUserScrolledUp(false); pin();
//          }
//        }
//      This fires when a pure clientHeight GROW (composer shrink, window resize,
//      mobile keyboard dismiss) resizes the scroll viewport but NO scroll event
//      is dispatched — so onScrolled can't recover the "stuck on ↓ Latest" case.
//      The branch re-engages `following` only when the grow lands the reader at
//      the bottom (nearBottom()'s 24px) AND they were near the tail pre-resize.
//
// FIXED (dual gate — P1-WEB-042 no-yank + bug-2b recovery): two gates, both
// required. (1) nearBottom()'s 24px "now at the bottom" (the SAME standard
// onScrolled + the jump pill use — NOT classifyScrollDelta's 1px atBottom, which
// a composer-shrink recovery lands ~10px outside). (2) the pre-resize baseline
// (pinnedGeom) gap is within RECOVERY_TAIL_GAP (64px). onScrolled advances
// pinnedGeom to the settled geometry on every scroll, so a deliberate ~30px
// one-line scroll-up leaves a ~30px baseline gap; 64px admits that nudge
// (bug-2b) while rejecting a mid-history ~300px reader (P1-WEB-042 no-yank).
// The distinguishing signal is the pre-resize gap MAGNITUDE, not the grow size.
// These tests pin both invariants at the observer seam so a regression (bare
// nearBottom() yank, OR a too-strict baseline that drops the bug-2b recovery) is
// caught.
//
// Fixture pattern follows ChatViewAutosize.test.tsx (jsdom + controllable
// ResizeObserver / scroll geometry / requestAnimationFrame) and
// ChatViewPartlessMessage.test.tsx (setState message seeding). jsdom has NO
// layout engine, so scrollHeight / clientHeight / scrollTop are installed as
// configurable, WRITABLE own properties on the .chat-scroll element and mutated
// directly to model viewport changes. The following() signal is observed
// indirectly via the "↓ Latest" jump pill (rendered iff !following() &&
// messages().length > 0 — see ChatView.tsx ~L2674), which is why one partless
// message is seeded.

// jsdom lacks window.matchMedia (read at module-load time by layout.ts via
// ChatView's transitive deps). Import the shared stub BEFORE any import that
// triggers layout.ts — see _matchMedia.ts.
import "./_matchMedia";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";

// ChatView reads agents()/models() during render (the composer bar). Provide
// minimal fixtures (same shape as ChatViewPartlessMessage.test.tsx) so the
// component mounts without the real loaders' network calls. We never exercise
// send(), so sync/queue stay real.
vi.mock("../../src/agents", () => ({
  agents: () => [{ name: "build", description: "build agent", mode: "primary" }],
  selectedAgent: () => "build",
  agentForSession: () => "build",
  awaitSendAgent: async () => ({ ok: true, agent: "build" }),
  resolveAgentForSession: () => ({ state: "agent", agent: "build" }),
  adoptDraftAgent: vi.fn(),
  selectAgentForSession: vi.fn(),
  loadAgents: vi.fn(),
  setSelectedAgent: vi.fn(),
}));

vi.mock("../../src/models", () => ({
  models: () => [{
    providerID: "test",
    modelID: "m1",
    provider: "Test",
    name: "M1",
    label: "Test / M1",
    variants: [],
  }],
  selectionFor: () => null,
  findModel: () => undefined,
  chooseVariant: vi.fn(),
  chooseModel: vi.fn(),
  applyModel: vi.fn(),
  loadModels: vi.fn(),
}));

// --- Controllable ResizeObserver -------------------------------------------
// Records every (element, callback) pair from .observe() and exposes a static
// .trigger(target) that invokes ONLY the callback registered for `target`. This
// lets the test fire the scrollEl RO in isolation — the contentEl RO registered
// by the first onMount is never triggered here.
type ROCb = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;
const roRegistrations: { el: Element; cb: ROCb }[] = [];
const FAKE_RO: ResizeObserver = {} as ResizeObserver;

class ControllableRO {
  private cb: ROCb;
  constructor(cb: ROCb) {
    this.cb = cb;
  }
  observe(el: Element): void {
    roRegistrations.push({ el, cb: this.cb });
  }
  unobserve(): void {}
  disconnect(): void {}
  static trigger(target: Element): void {
    for (const r of roRegistrations) {
      if (r.el === target) r.cb([], FAKE_RO);
    }
  }
}

// --- Controllable requestAnimationFrame ------------------------------------
// The session-switch effect schedules `requestAnimationFrame(() => { if
// (!ready()) maybeRestore(); })` as the fallback that positions the viewport
// and flips `ready`. Replacing rAF with a manual queue makes that fallback fire
// ONLY on an explicit flushRaf(), so the test controls exactly when `ready`
// flips — a prerequisite for the scrollEl RO branch, which early-returns while
// `!ready()`.
const rafQueue: FrameRequestCallback[] = [];
const flushRaf = (): void => {
  // Drain in batches; callbacks may queue further rAFs. Bounded to avoid an
  // accidental infinite loop from a component that re-schedules every frame.
  let guard = 0;
  while (rafQueue.length && guard < 50) {
    const batch = rafQueue.splice(0);
    const t = performance.now();
    for (const cb of batch) cb(t);
    guard++;
  }
};

// Solid flushes reactive DOM updates via microtasks; a 0ms setTimeout returns
// only after the microtask queue drains.
const flushMicro = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

// --- Geometry model --------------------------------------------------------
// jsdom has no layout engine: native scrollHeight/clientHeight/scrollTop are
// constant 0. Install configurable, WRITABLE own properties on the .chat-scroll
// element so nearBottom()/geom()/pin() read controlled values AND pin()'s
// `scrollEl.scrollTop = scrollEl.scrollHeight` assignment lands.
type Geom = { scrollTop?: number; scrollHeight?: number; clientHeight?: number };
function setGeom(el: HTMLElement, g: Geom): void {
  for (const key of Object.keys(g) as (keyof Geom)[]) {
    Object.defineProperty(el, key, {
      configurable: true,
      writable: true,
      value: g[key],
    });
  }
}

// Import ChatView AFTER the mocks are registered.
import ChatView from "../../src/components/ChatView";
import { setState } from "../../src/sync/store";
// lib/scroll's read-anchor `cache` is a MODULE-level map loaded from localStorage
// once at import. ChatView's onCleanup runs flushReadCursor() synchronously on
// unmount, which calls setReadAnchor(sid, cand) — writing that in-memory cache.
// localStorage.clear() does NOT reset the already-loaded cache, so the anchor
// leaks from one test into the next, flipping maybeRestore onto its anchor
// branch (scrollTop += delta; delta=0 in jsdom) instead of the bottom-pin else
// branch. clearReadAnchor(SID) in beforeEach wipes it for a clean restore.
import { clearReadAnchor } from "../../src/lib/scroll";

// A completed assistant message with ZERO resident parts — the minimal message
// shape that mounts cleanly in jsdom (no Part.tsx / markdown / streaming
// rendering) while satisfying messages().length > 0 so the "↓ Latest" jump pill
// (the DOM proxy for following()) can render. sid/mid parameterize the
// session-switch pin (P4-A10): the entering session gets its own message so
// no store state is shared with the leaving one.
const SID = "s1";
const seedPartless = (sid: string = SID, mid: string = "m1"): void => {
  setState("messages", sid, {
    order: [mid],
    byId: {
      [mid]: {
        id: mid,
        info: { id: mid, sessionID: sid, role: "assistant", time: { created: 1000, completed: 2000 } },
        partOrder: [],
        parts: {},
      },
    },
  });
  setState("messagesDelivered", sid, true);
};

// Sessions used beyond SID by the session-switch pin (P4-A10) — registered
// per-test so afterEach can mirror the SID cleanup and no store state leaks
// across tests on failure paths (ChatViewEinkEscapeFollow.test.tsx idiom).
const extraSids: string[] = [];

// Constants modelled on nearBottom()'s < 24px threshold.
const SH = 1000; // scrollHeight (tall content)
const PORT = 400; // clientHeight (modest viewport)
const UP_TOP = 300; // scrollTop after the scroll-up: gap = SH - UP_TOP - PORT = 300
// A NEAR-bottom scrollTop: gap = SH - NEAR_BOTTOM - PORT = 10 (< 24, so the
// reader is "near the bottom" while following()=false — the genuine "stuck on
// ↓ Latest" recovery case the branch exists for). The residual vs the post-pin
// baseline (scrollTop=SH, max=SH-PORT=600) is 590-600 = -10, outside epsilon,
// so onScrolled drops following on this scroll-up.
const NEAR_BOTTOM = 590;

// bug-2b (recovery must fire): a ~30px one-line scroll-up from the tail (gap =
// 30, JUST past nearBottom's 24px so following drops + ↓Latest appears), then a
// composer shrink (clientHeight GROWS +20px → PORT→420) landing gap_now = 10
// (< 24, back at the bottom). 30 < RECOVERY_TAIL_GAP(64) → the RO re-engages.
// Mirrors the e2e scroll-follow.spec.ts bug-2b case at the observer seam.
const BUG2B_SCROLL_UP = 570; // gap = SH - 570 - PORT = 30
const BUG2B_GROWN_PORT = 420; // +20px grow (one autosize row); gap_now = 10

// --- Shared harness hooks (both describe blocks below) ----------------------
// Extracted so the S2 content-RO pins reuse the exact same jsdom/RO/rAF setup.
let rafSaved: typeof window.requestAnimationFrame;

function harnessBefore(): void {
  (globalThis as any).fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => "",
  })) as any;
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
  (globalThis as any).PointerEvent = class extends MouseEvent {
    pointerId = 0;
    pointerType = "";
  };
  (globalThis as any).ResizeObserver = ControllableRO;
  rafSaved = window.requestAnimationFrame;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  }) as typeof window.requestAnimationFrame;
  localStorage.clear();
  // Wipe the module-level read-anchor cache (see clearReadAnchor import note):
  // the prior test's onCleanup wrote it synchronously at unmount.
  clearReadAnchor(SID);
}

function harnessAfter(): void {
  cleanup();
  (globalThis as any).fetch = undefined;
  window.requestAnimationFrame = rafSaved;
  roRegistrations.length = 0;
  rafQueue.length = 0;
  setState("messages", SID, undefined as any);
  setState("messagesDelivered", SID, undefined as any);
  for (const s of extraSids) {
    setState("messages", s, undefined as any);
    setState("messagesDelivered", s, undefined as any);
    clearReadAnchor(s);
  }
  extraSids.length = 0;
  clearReadAnchor(SID);
  localStorage.clear();
}

describe("P1-WEB-042 — scrollEl ResizeObserver nearBottom() re-engagement", () => {
  beforeEach(harnessBefore);
  afterEach(harnessAfter);

  // Shared mount: renders ChatView, seeds one partless message, runs the
  // maybeRestore rAF fallback so ready()=true + following()=true + pin()'d at
  // the bottom, then scrolls the viewport up to establish following()=false.
  // `scrollToTop` picks the post-scroll-up position: the default UP_TOP leaves
  // a 300px material gap (>> nearBottom's 24px threshold); NEAR_BOTTOM leaves a
  // <24px gap (the "stuck on ↓ Latest" recovery case). Returns handles to DOM.
  async function mountScrolledUp(scrollToTop: number = UP_TOP) {
    const { container } = render(() => <ChatView sessionId={SID} />);
    seedPartless();
    const scroll = () => container.querySelector(".chat-scroll") as HTMLDivElement;

    // Let onMount effects run (register both ResizeObservers).
    await flushMicro();
    expect(scroll()).toBeTruthy();

    // Initial geometry: scrollTop deliberately 0 (NOT the bottom) so the
    // post-flush assertion below DISTINGUISHES "maybeRestore ran pin()" from
    // "maybeRestore never ran". scrollHeight/clientHeight define the pin target
    // and the nearBottom() math.
    setGeom(scroll(), { scrollTop: 0, scrollHeight: SH, clientHeight: PORT });

    // maybeRestore rAF fallback -> ready=true, following=true, pin() sets
    // scrollTop = scrollHeight (= SH).
    flushRaf();
    await flushMicro();

    // Precondition: pin() ran (scrollTop moved 0 -> SH) AND following is on
    // (no jump pill). If this fails, the observer branch under test can never
    // execute (it early-returns while !ready()), so every case below is moot.
    expect(scroll().scrollTop).toBe(SH);
    expect(container.querySelector(".jump")).toBeNull();

    // Scroll the viewport up to `scrollToTop`. The dual-axis reducer in
    // onScrolled classifies any residual-outside-epsilon move as a genuine
    // user-scroll-up -> following drops, userScrolledUp arms.
    setGeom(scroll(), { scrollTop: scrollToTop });
    scroll().dispatchEvent(new Event("scroll"));
    await flushMicro();

    // onScrolled dropped following -> the jump pill is now present.
    expect(container.querySelector(".jump")).toBeTruthy();

    return { container, scroll };
  }

  it("positive (P1-WEB-042 fixed): a pure clientHeight GROW mid-transcript does NOT yank a mid-history reader to the tail", async () => {
    const { container, scroll } = await mountScrolledUp();

    // Count dispatched scroll events across the remainder of the test.
    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // Simulate a pure clientHeight GROW (composer shrink / keyboard dismiss)
    // on a reader scrolled up mid-history: gap = SH - UP_TOP - grownPort =
    // 1000 - 300 - 720 = -20, which trips bare nearBottom() even though the
    // reader was 300px from the bottom BEFORE the resize. Crucially this is a
    // programmatic geometry change — NO scroll event is dispatched.
    const GROWN_PORT = 720;
    setGeom(scroll(), { clientHeight: GROWN_PORT });
    expect(scroll().scrollTop).toBe(UP_TOP); // unchanged by the geometry write
    expect(scrollCount).toBe(0); // and no scroll event fired for it

    // Trigger ONLY the scrollEl ResizeObserver (contentEl RO stays dormant).
    ControllableRO.trigger(scroll());
    await flushMicro();

    // FIXED (P1-WEB-042): the branch consults the dual-axis baseline
    // (pinnedGeom: the reader was 300px from the bottom) and so does NOT
    // re-engage following and does NOT pin. The reader stays put mid-history;
    // the jump pill remains; zero scroll events.
    expect(container.querySelector(".jump")).toBeTruthy(); // following stays off
    expect(scroll().scrollTop).toBe(UP_TOP); // position preserved (no yank)
    expect(scrollCount).toBe(0); // no scroll event
  });

  it("negative: a viewport resize that leaves a material gap from the bottom does NOT force-follow or move the viewport", async () => {
    const { container, scroll } = await mountScrolledUp();

    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // Keep the material gap (no geometry change): SH - UP_TOP - PORT = 300 > 24.
    // Trigger the SAME scrollEl observer.
    ControllableRO.trigger(scroll());
    await flushMicro();

    // The branch's nearBottom() guard is false -> nothing fires: position is
    // preserved, following stays off (jump pill still present), no scroll event.
    expect(scroll().scrollTop).toBe(UP_TOP);
    expect(container.querySelector(".jump")).toBeTruthy();
    expect(scrollCount).toBe(0);
  });

  it("isolation: a legit near-bottom re-engagement is caused by the observer callback, not a synthetic scroll event", async () => {
    // Mount scrolled to a NEAR-bottom stuck position (following()=false but
    // only ~10px from the bottom — the genuine "stuck on ↓ Latest" recovery
    // case the branch exists for). A pure clientHeight GROW then lands the
    // reader AT the bottom; the fixed branch re-engages because the baseline
    // was near-bottom (contrast the positive case, where a 300px gap means no
    // re-engagement).
    const { container, scroll } = await mountScrolledUp(NEAR_BOTTOM);

    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // Step 1 — apply the geometry change but DO NOT trigger the observer yet.
    // The geometry change alone must NOT re-engage following: there is no
    // scroll event for onScrolled to handle, and no other path flips following
    // on without the RO firing.
    setGeom(scroll(), { clientHeight: 720 });
    await flushMicro();
    expect(scrollCount).toBe(0);
    expect(container.querySelector(".jump")).toBeTruthy(); // still not following

    // Step 2 — NOW trigger ONLY the scrollEl observer. With zero scroll events
    // throughout, the only possible cause of re-engagement is the callback.
    ControllableRO.trigger(scroll());
    await flushMicro();

    expect(container.querySelector(".jump")).toBeNull(); // following re-engaged
    expect(scroll().scrollTop).toBe(SH); // pin aligned to bottom
    expect(scrollCount).toBe(0); // zero scroll events total
  });

  it("bug-2b recovery: a ~30px scroll-up (one line) + a small composer-shrink grow re-engages following", async () => {
    // The e2e scroll-follow.spec.ts bug-2b case at the observer seam. A reader
    // essentially at the tail scrolls UP ~30px (one line — just past nearBottom's
    // 24px so following drops + ↓Latest appears), then shrinks the composer
    // (autosize → clientHeight GROWS ~20px), landing back within nearBottom. The
    // RO MUST re-engage — this is the genuine "stuck on ↓ Latest" recovery. It is
    // the motivating counter-case to the P1-WEB-042 no-yank test above: there the
    // reader is ~300px up (mid-history) and a grow must NOT yank; here the reader
    // is ~30px up (at the tail) and a grow MUST recover. The pinnedGeom baseline
    // gap is exactly the scroll-up distance (30px) because onScrolled advances
    // pinnedGeom to the settled geometry on every scroll — so this case fails the
    // OLD strict <24 baseline gate (30 > 24) and proves the RECOVERY_TAIL_GAP
    // widening is load-bearing, not decorative.
    const { container, scroll } = await mountScrolledUp(BUG2B_SCROLL_UP);

    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // Composer-shrink-magnitude grow: clientHeight +20px (one autosize row). New
    // gap = SH - BUG2B_SCROLL_UP - BUG2B_GROWN_PORT = 10 (< nearBottom 24); no
    // clamp (570 < newMax = SH - 420 = 580), so scrollTop is unchanged and NO
    // scroll event is dispatched for the geometry write.
    setGeom(scroll(), { clientHeight: BUG2B_GROWN_PORT });
    expect(scroll().scrollTop).toBe(BUG2B_SCROLL_UP); // unchanged by the geometry write
    expect(scrollCount).toBe(0); // and no scroll event fired for it

    // Trigger ONLY the scrollEl ResizeObserver (contentEl RO stays dormant).
    ControllableRO.trigger(scroll());
    await flushMicro();

    // Recovery: following re-engaged (↓Latest gone), pin aligned to the bottom,
    // and zero scroll events total (the RO branch recovered with no scroll event
    // — the path onScrolled cannot take).
    expect(container.querySelector(".jump")).toBeNull(); // following re-engaged
    expect(scroll().scrollTop).toBe(SH); // pin aligned to bottom
    expect(scrollCount).toBe(0); // zero scroll events total
  });

  it("bug-2b guardrail: a mid-history reader (~300px) is NOT yanked even though a large grow overlaps the bottom", async () => {
    // The P1-WEB-042 no-yank invariant restated as the bug-2b sibling: a reader
    // scrolled up mid-history (gap = 300, via UP_TOP) whose viewport GROWS enough
    // to OVERLAP the bottom (clientHeight → 720, gap_now = -20, clamped) must NOT
    // re-engage following. 300 > RECOVERY_TAIL_GAP(64) → no yank. This is the
    // case that distinguishes "near-tail recovery" (bug-2b, gap 30) from
    // "mid-history overlap" (P1-WEB-042, gap 300): same large grow, different
    // baseline gap — only the gap magnitude separates them.
    const { container, scroll } = await mountScrolledUp(UP_TOP);

    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // Large clientHeight grow that overlaps the bottom: gap_now = SH - UP_TOP -
    // 720 = -20 (clamped to 0 → nearBottom true), yet the reader was 300px up.
    setGeom(scroll(), { clientHeight: 720 });
    expect(scroll().scrollTop).toBe(UP_TOP); // unchanged by the geometry write
    expect(scrollCount).toBe(0);

    ControllableRO.trigger(scroll());
    await flushMicro();

    // No yank: following stays off (↓Latest present), position preserved, no
    // scroll event.
    expect(container.querySelector(".jump")).toBeTruthy(); // following stays off
    expect(scroll().scrollTop).toBe(UP_TOP); // position preserved (no yank)
    expect(scrollCount).toBe(0); // no scroll event
  });
});

// ─── S2 — contentEl-ResizeObserver upward residual: layout churn vs reader intent ───
//
// Characterizes the `d.intent === "user-scroll-up"` branch of the contentEl
// ResizeObserver callback (ChatView.tsx ~L1473-1512): the following→false
// transition that fires on a LAYOUT frame rather than a scroll event or a
// reader action. The pill gate itself is purely `!following()` — geometry plays
// no part — so a drop on a layout frame mounts "↓ Latest" wherever the viewport
// happens to sit.
//
// Frame geometry is what REAL engines produce (S2 probe `phys`, Chromium +
// Firefox, 2026-12-07): with the viewport at the tail, a layout that shrinks
// content ABOVE the browser's scroll anchor by A px while content at/below it
// grows by B px moves scrollTop UP by A and leaves the viewport B px above the
// tail (scrollHeight unchanged when A === B). classifyScrollDelta reports that
// upward residual as "user-scroll-up" — its churn guards cover viewport delta
// and DOWN content-insert only — although no gesture produced it.
//
// Provenance rule (input sensors on .chat-main, ChatView.tsx ~L1751-1776): the
// branch drops only while wheel/pointer/key input is FRESH; a no-input
// up-residual is scroll-anchoring churn and is re-glued. Scope note for a real
// engine: the browser also dispatches a scroll event for the anchoring
// adjustment. When that event is observed BEFORE this observer runs (layout
// forced inside a task, or a net-zero content-size change so the observer
// never fires), the same residual arrives through onScrolled's scroll-away
// branch instead — that seam is the nested "P4 Rule A" block below (a scroll
// event with NO layout evidence keeps its round-0 drop, pinned by
// ChatViewEinkEscapeFollow.test.tsx "no escape: the SAME churn frame still
// drops following").
//
// Every pin records { pill, gap, startingMode, events } and asserts the record.
describe("S2 + P4 — scroll-follow churn vs reader intent (content-RO, scroll-event and reached-bottom seams)", () => {
  beforeEach(harnessBefore);
  afterEach(harnessAfter);

  // The PHYSICAL tail: pin() writes scrollTop = scrollHeight and relies on the
  // browser clamp, which jsdom never applies.
  const TAIL = SH - PORT; // 600
  type PinRecord = { pill: boolean; gap: number; startingMode: string; events: string[] };

  // `session` (P4-A10): a session accessor instead of the fixed SID, so ONE
  // mounted ChatView can be switched between sessions through a signal — the
  // production shape (App.tsx reuses the instance across selection changes,
  // so its component-scoped state travels with it).
  function mountView(session: () => string = () => SID) {
    const { container } = render(() => <ChatView sessionId={session()} />);
    seedPartless(session());
    const scroll = () => container.querySelector(".chat-scroll") as HTMLDivElement;
    const content = () => container.querySelector(".chat-content") as HTMLDivElement;
    const main = () => container.querySelector(".chat-main") as HTMLElement;
    return { container, scroll, content, main };
  }

  function pinRecord(container: HTMLElement, scroll: HTMLElement, startingMode: string, events: string[]): PinRecord {
    return {
      pill: !!container.querySelector(".jump"),
      gap: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight,
      startingMode,
      events,
    };
  }

  // Mount FOLLOWING at the physical tail with a clean classifier baseline. The
  // maybeRestore fallback pins scrollTop = SH (unclamped in jsdom), so the
  // viewport is then placed at the real tail and the scroll event a browser
  // fires for that clamp is delivered: onScrolled classifies reached-bottom
  // (residual 0, following unchanged) and advances pinnedGeom to {TAIL, SH, PORT}.
  async function mountFollowingAtTail(session?: () => string) {
    const h = mountView(session);
    await flushMicro();
    setGeom(h.scroll(), { scrollTop: 0, scrollHeight: SH, clientHeight: PORT });
    flushRaf();
    await flushMicro();
    expect(h.scroll().scrollTop).toBe(SH); // maybeRestore ran pin()
    setGeom(h.scroll(), { scrollTop: TAIL });
    h.scroll().dispatchEvent(new Event("scroll"));
    await flushMicro();
    expect(h.scroll().scrollTop).toBe(TAIL);
    expect(h.container.querySelector(".jump")).toBeNull(); // following
    // The contentEl ResizeObserver must be registered for .chat-content, or the
    // trigger below would reach some other observer instead of the branch under test.
    expect(roRegistrations.some((r) => r.el === h.content())).toBe(true);
    return h;
  }

  // Park the reader mid-history via a genuine scroll-away: `inputBacked` first
  // fires the passive wheel sensor on .chat-main (stamps pendingInputAt), so the
  // scroll-away branch arms the durable input-backed park; without it the park
  // is a bare programmatic reposition (no park armed).
  async function parkReader(h: ReturnType<typeof mountView>, inputBacked: boolean, events: string[]): Promise<void> {
    if (inputBacked) {
      h.main().dispatchEvent(new WheelEvent("wheel", { deltaY: -(TAIL - UP_TOP), bubbles: true }));
      events.push(`wheel(−${TAIL - UP_TOP}) on .chat-main: pendingInputAt stamped (fresh)`);
    }
    setGeom(h.scroll(), { scrollTop: UP_TOP });
    h.scroll().dispatchEvent(new Event("scroll"));
    await flushMicro();
    events.push(`scroll event st ${TAIL}→${UP_TOP} (${inputBacked ? "input-backed" : "no input"}): following drops, gap ${SH - UP_TOP - PORT}`);
    expect(h.container.querySelector(".jump")).toBeTruthy(); // parked: pill mounted
  }

  it("P2 — a no-input content-RO frame with a −3px residual inside the 24px band is layout churn: following keeps, no ↓ Latest pill", async () => {
    const { container, scroll, content } = await mountFollowingAtTail();
    const events = [
      "load: maybeRestore pins → following",
      `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
    ];
    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // The real-engine frame (probe `phys`, shrinkAbove3_growBelow3): content
    // above the browser's scroll anchor shrinks 3px while content at/below it
    // grows 3px in ONE layout → scrollTop 600→597, scrollHeight unchanged, the
    // viewport 3px above the tail. No gesture: pendingInputAt stays 0. A
    // ResizeObserver frame dispatches NO scroll event.
    setGeom(scroll(), { scrollTop: TAIL - 3 });
    events.push(`layout: shrink 3px above anchor + grow 3px below → st ${TAIL - 3}, sh ${SH}, ch ${PORT} (gap 3)`);
    expect(scrollCount).toBe(0); // no scroll event for the frame

    // ONLY the contentEl RO (the scrollEl RO stays dormant).
    ControllableRO.trigger(content());
    await flushMicro();
    events.push("content-RO: residual −3, pendingInputAt 0 → churn → re-glue");

    // INTENDED: with no reader intent an upward residual is layout churn.
    // Following keeps (no pill), the viewport is re-glued to the tail, and no
    // scroll event was needed (the path only the observer can take).
    expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
      pill: false,
      gap: 0,
      startingMode: "following (tail, gap 0)",
      events,
    });
    expect(scroll().scrollTop).toBe(TAIL);
    expect(scrollCount).toBe(0);
  });

  it("P3 — the same frame right after a wheel on .chat-main is reader intent: following drops and the ↓ Latest pill mounts at gap 3", async () => {
    const { container, scroll, content, main } = await mountFollowingAtTail();
    const events = [
      "load: maybeRestore pins → following",
      `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
    ];
    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // A real wheel gesture over the scroll surface — the passive sensor on
    // .chat-main stamps pendingInputAt (fresh for INPUT_FRESHNESS_MS).
    main().dispatchEvent(new WheelEvent("wheel", { deltaY: -3, bubbles: true }));
    events.push("wheel(−3) on .chat-main: pendingInputAt stamped (fresh)");
    setGeom(scroll(), { scrollTop: TAIL - 3 });
    events.push(`layout frame: st ${TAIL - 3}, sh ${SH}, ch ${PORT} (gap 3)`);
    expect(scrollCount).toBe(0);

    ControllableRO.trigger(content());
    await flushMicro();
    events.push("content-RO: residual −3 with fresh input → reader intent → drop");

    // INTENDED: fresh physical input makes the same residual a genuine
    // scroll-away — following drops, the pill mounts, the reader's position wins.
    expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
      pill: true,
      gap: 3,
      startingMode: "following (tail, gap 0)",
      events,
    });
    expect(scroll().scrollTop).toBe(TAIL - 3); // no re-glue over the reader
    expect(scrollCount).toBe(0);
  });

  it("P4a — a NON-input-backed park that a collapse-to-fit clamp lands at the bottom re-engages following (nothing of the reader's to protect)", async () => {
    const h = await mountFollowingAtTail();
    const { container, scroll, content } = h;
    const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
    await parkReader(h, false, events);

    // The run collapses until everything fits: scrollHeight 1000 → 300 (≤ PORT)
    // and the browser clamps scrollTop 300 → 0. Both notifications of that
    // frame are delivered here (observer, then the clamp's scroll event; the
    // engine's order between them is immaterial — following is already off, so
    // the observer only advances the baseline).
    setGeom(scroll(), { scrollTop: 0, scrollHeight: 300 });
    ControllableRO.trigger(content());
    scroll().dispatchEvent(new Event("scroll"));
    await flushMicro();
    events.push("collapse-to-fit: sh 1000→300, clamp st 300→0; content-RO (no branch) + scroll event → reached-bottom");

    // INTENDED (ChatView.tsx reached-bottom branch: "a clamp that landed us at
    // the bottom"): a park with no reader intent is not protected — following
    // re-engages and the pill unmounts. (gap < 0: content shorter than viewport.)
    expect(pinRecord(container, scroll(), "not following (gap 300, no input-backed park)", events)).toEqual({
      pill: false,
      gap: -100,
      startingMode: "not following (gap 300, no input-backed park)",
      events,
    });
    expect(scroll().scrollTop).toBe(0);
  });

  // FIXED (P4 / S2b, Rule B — plan 2026-12-07 §3 Decide: "intent lost by system
  // contact"). The reached-bottom branch used to re-engage on a SYSTEM clamp
  // exactly as it does for a genuine scroll-back-to-bottom: `readingParked()`
  // only vetoed a fresh e-ink page write, and nothing consulted the input-backed
  // park (inputBackedAway) that onScrolled's scroll-away branch armed. The
  // reader's deliberate park was silently converted back to tail-follow — the
  // next turn then streamed under their hands. Rule B: over an input-backed
  // park, an arrival with NO reader movement (residual within epsilon) that a
  // content shrink evidences is a layout clamp — the park and its pill stay.
  // (Fresh input is deliberately NOT the discriminator: the collapse tap that
  // causes this very clamp is itself fresh input — see P4-B5 in the Rule B
  // block below.)
  it("P4b — an INPUT-backed park survives a collapse-to-fit clamp (Rule B: a layout clamp is not the reader's scroll-back)", async () => {
    const h = await mountFollowingAtTail();
    const { container, scroll, content } = h;
    const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
    await parkReader(h, true, events);

    setGeom(scroll(), { scrollTop: 0, scrollHeight: 300 });
    ControllableRO.trigger(content());
    scroll().dispatchEvent(new Event("scroll"));
    await flushMicro();
    events.push("collapse-to-fit: sh 1000→300, clamp st 300→0; content-RO (no branch) + scroll event → reached-bottom");

    // INTENDED: the reader wheeled away to read; a layout clamp is not their
    // scroll-back-to-bottom, so the park (and its pill) must survive.
    expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
      pill: true,
      gap: -100,
      startingMode: "not following (input-backed park, gap 300)",
      events,
    });
  });

  it("P4c — an INPUT-backed park survives a collapse that does not reach the reader: the pill stays and the viewport keeps its content", async () => {
    const h = await mountFollowingAtTail();
    const { container, scroll, content } = h;
    const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
    await parkReader(h, true, events);
    let scrollCount = 0;
    scroll().addEventListener("scroll", () => {
      scrollCount++;
    });

    // A run ABOVE the reader's viewport collapses by 100px: scrollHeight
    // 1000 → 900 and browser scroll-anchoring keeps the reader's content in
    // place by moving scrollTop 300 → 200. Both notifications are delivered
    // (observer, then the anchoring adjustment's scroll event; the engine's
    // order is immaterial — not following, not restored, latch cleared by the
    // genuine scroll-away, so the observer is a no-op here).
    setGeom(scroll(), { scrollTop: UP_TOP - 100, scrollHeight: 900 });
    ControllableRO.trigger(content());
    await flushMicro();
    scroll().dispatchEvent(new Event("scroll"));
    await flushMicro();
    events.push("collapse above: sh 1000→900, anchoring st 300→200; content-RO (no branch) + scroll event → still parked");
    expect(scrollCount).toBe(1);

    // INTENDED: a parked reader is never yanked by layout — the pill stays and
    // the viewport keeps showing the same content (anchored 100px higher; the
    // distance to the tail is unchanged at 900 − 200 − 400 = 300).
    expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
      pill: true,
      gap: 300,
      startingMode: "not following (input-backed park, gap 300)",
      events,
    });
    expect(scroll().scrollTop).toBe(UP_TOP - 100);
  });

  // ─── P4 / S2b — Rule A: the scroll-event seam ───────────────────────────────
  //
  // onScrolled's scroll-away branch (the `user-scroll-up` arm) is the OTHER door
  // the same anchoring residual walks through: on a real engine the scroll event
  // for a layout frame can be observed BEFORE the content ResizeObserver runs
  // (S2 traces: stream-chunk frames arrive `scroll +24 → ro +26`), and a net-zero
  // content frame never fires the observer at all (S2 probe `p2frame`, 12/12 on
  // both engines). Rule A: while following, a scroll-up with NO fresh input is
  // churn — following keeps and the view re-glues — iff the frame is evidenced
  // as a layout frame by (a) the event's own net content shrink, or (b) a
  // content-RO size change within CONTENT_CHURN_MS (one-shot per observed
  // change, so a stale-input drag's second event still drops) AND the viewport
  // stays inside the 24px tail band — the band bounds BOTH kinds (A7 for (b),
  // A9 for (a): a scroll-up that leaves the tail band keeps the drop even when a
  // content change coincides). Everything else keeps the round-0 drop: a GROW
  // frame (the ChatViewEinkEscapeFollow.test.tsx `:311` pin's shape) and any
  // scroll-up with no layout evidence (focus, find-in-page, hash, a
  // programmatic scroll-up).
  describe("P4 Rule A — a no-input scroll-away evidenced as a layout frame is churn (scroll-event seam)", () => {
    // The real-engine Order-B frame: a run body collapses 60px ABOVE the browser's
    // scroll anchor while a streamed chunk lands 8px at/below it, in ONE layout.
    // Anchoring moves scrollTop 600→540; scrollHeight 1000→948; the viewport sits
    // 8px above the new tail. residual −8 (user-scroll-up for the reducer — its
    // churn guards cover viewport delta and DOWN inserts only), contentDelta −52.
    const ANCHORED_ST = 540;
    const ANCHORED_SH = 948; // new tail = 948 − 400 = 548

    // (b) evidence: a streamed chunk grows the content (1000 → 1020) and the
    // content RO re-glues to the new tail (620) — the size change is OBSERVED
    // (contentResizeAt stamped).
    async function mountAfterStreamedChunk(session?: () => string) {
      const h = await mountFollowingAtTail(session);
      setGeom(h.scroll(), { scrollHeight: SH + 20 });
      ControllableRO.trigger(h.content()); // the chunk's RO frame: re-glue to 1020 − 400 = 620
      await flushMicro();
      expect(h.scroll().scrollTop).toBe(620);
      expect(h.container.querySelector(".jump")).toBeNull();
      return h;
    }

    it("P4-A1 — no input + a net-shrink frame observed before the observer: churn — no pill, re-glued to the tail", async () => {
      const { container, scroll } = await mountFollowingAtTail();
      const events = [
        "load: maybeRestore pins → following",
        `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
      ];
      setGeom(scroll(), { scrollTop: ANCHORED_ST, scrollHeight: ANCHORED_SH });
      events.push(`layout frame: collapse 60px above the anchor + 8px growth below → st ${ANCHORED_ST}, sh ${ANCHORED_SH}, ch ${PORT} (gap 8); residual −8, contentDelta −52; NO content RO yet`);
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("scroll event (observed BEFORE the observer): no input, net shrink → churn → re-glue");

      // INTENDED (Rule A(a)): no reader intent + the event's own content shrink +
      // the viewport inside the tail band (gap 8) = scroll-anchoring churn.
      // Following keeps, the viewport is re-glued to the new tail, and no
      // park/latch is armed. (Outside the band the same evidence keeps the drop
      // — A9.)
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: false,
        gap: 0,
        startingMode: "following (tail, gap 0)",
        events,
      });
      expect(scroll().scrollTop).toBe(548); // re-glued to the new tail
    });

    it("P4-A2 — the same frame right after a wheel on .chat-main is reader intent: following drops and the pill mounts at gap 8", async () => {
      const { container, scroll, main } = await mountFollowingAtTail();
      const events = [
        "load: maybeRestore pins → following",
        `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
      ];
      main().dispatchEvent(new WheelEvent("wheel", { deltaY: -8, bubbles: true }));
      events.push("wheel(−8) on .chat-main: pendingInputAt stamped (fresh)");
      setGeom(scroll(), { scrollTop: ANCHORED_ST, scrollHeight: ANCHORED_SH });
      events.push(`layout frame: st ${ANCHORED_ST}, sh ${ANCHORED_SH}, ch ${PORT} (gap 8); residual −8, contentDelta −52`);
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("scroll event: residual −8 with fresh input → reader intent → drop");

      // INTENDED: fresh physical input keeps the real drop path — the reader's
      // position wins, the pill is their resume control.
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: true,
        gap: 8,
        startingMode: "following (tail, gap 0)",
        events,
      });
      expect(scroll().scrollTop).toBe(ANCHORED_ST); // no re-glue over the reader
    });

    it("P4-A3 — no input and NO content change (focus / find-in-page / hash / a programmatic scroll-up): today's drop stands", async () => {
      const { container, scroll } = await mountFollowingAtTail();
      const events = [
        "load: maybeRestore pins → following",
        `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
      ];
      setGeom(scroll(), { scrollTop: TAIL - 30 });
      events.push(`scroll event: st ${TAIL - 30}, sh ${SH}, ch ${PORT} (gap 30); residual −30, contentDelta 0, no content RO`);
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("scroll event: no input, no layout evidence → drop (round-0 semantics)");

      // INTENDED: an input-less system scroll-up with no content change is not
      // attributable to a layout frame — it drops exactly as before Rule A.
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: true,
        gap: 30,
        startingMode: "following (tail, gap 0)",
        events,
      });
      expect(scroll().scrollTop).toBe(TAIL - 30);
    });

    it("P4-A4 — no input + a net-zero frame right after a content-RO size change, inside the tail band: churn — no pill, re-glued", async () => {
      const { container, scroll } = await mountAfterStreamedChunk();
      const events = [
        "load: maybeRestore pins → following",
        `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
        "streamed chunk: sh 1000→1020, content-RO re-glue → st 620 (a content size change was observed)",
      ];
      setGeom(scroll(), { scrollTop: 617 });
      events.push("net-zero layout frame: shrink 3px above the anchor + grow 3px below → st 617, sh 1020 (gap 3); residual −3, contentDelta 0; the observer does NOT fire");
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("scroll event: no input, a content size change was just observed, gap 3 inside the 24px band → churn → re-glue");

      // INTENDED (Rule A(b)): the S2 probe's `p2frame` defect shape — the pill
      // used to mount 3px above the tail with the newest content on screen.
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: false,
        gap: 0,
        startingMode: "following (tail, gap 0)",
        events,
      });
      expect(scroll().scrollTop).toBe(620); // re-glued to the tail
    });

    it("P4-A5 — the observer-evidenced absorption is ONE-SHOT: a second no-input scroll-up IN the tail band, with no layout change since, drops", async () => {
      // Frozen clock, A6's idiom, for the opposite purpose: the stamp is taken
      // at t0 and the clock never advances, so CONTENT_CHURN_MS cannot expire
      // between the two events. On a slow machine the second event must not
      // drop merely because 300ms of wall time went by — the one-shot consume
      // is the only thing left that can clear the evidence.
      let now = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const { container, scroll } = await mountAfterStreamedChunk();
        const events = [
          "load: maybeRestore pins → following",
          `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
          "streamed chunk: sh 1000→1020, content-RO re-glue → st 620 (a content size change was observed)",
        ];

        // Event 1 — A4's frame exactly: absorbed on the observed change, which
        // that absorption consumes, and the viewport is re-glued to 620.
        setGeom(scroll(), { scrollTop: 617 });
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        events.push("net-zero frame + scroll event: st 617, sh 1020 (gap 3); residual −3, contentDelta 0; no input, the observed change vouches → churn → re-glue to 620 (the stamp is consumed)");
        expect(scroll().scrollTop).toBe(620);
        expect(container.querySelector(".jump")).toBeNull(); // precondition: the layout-evidenced event was absorbed

        // Event 2 — the IDENTICAL frame with NO new content RO: the same gap 3
        // (inside the 24px band), the same zero contentDelta, the same absent
        // input. Nothing evidences this frame as layout any more, so it drops.
        setGeom(scroll(), { scrollTop: 617 });
        events.push("second net-zero frame + scroll event: st 617, sh 1020, ch 400 (gap 3); residual −3, contentDelta 0, NO new content RO");
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        events.push("scroll event: no input, the observed change was already consumed → nothing vouches → drop");

        // INTENDED: one observed size change explains ONE scroll event (an
        // anchoring adjustment dispatches one). The second event sits at A4's
        // geometry, so the tail band cannot be what forces this drop — the
        // consumed stamp is the ONLY difference from A4. (An earlier form put
        // this event at gap 30, outside the band: the band forced the drop and
        // the one-shot consume was unverified.)
        expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
          pill: true,
          gap: 3,
          startingMode: "following (tail, gap 0)",
          events,
        });
        expect(scroll().scrollTop).toBe(617); // not re-glued over the drop
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("P4-A6 — the observer-evidenced absorption is BOUNDED: the same net-zero frame drops once CONTENT_CHURN_MS has elapsed", async () => {
      // ChatView.tsx stamps `contentResizeAt = Date.now()` in the content RO and
      // compares `Date.now() - contentResizeAt < CONTENT_CHURN_MS` (300) in
      // onScrolled. Freeze exactly that clock (the real timers behind
      // flushMicro/flushRaf stay real) so the window boundary is deterministic.
      let now = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const { container, scroll } = await mountAfterStreamedChunk();
        const events = [
          "load: maybeRestore pins → following",
          `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
          "streamed chunk: content-RO size change observed at t0 (frozen clock)",
          "clock → t0 + 301ms (CONTENT_CHURN_MS = 300 elapsed)",
          "net-zero frame + scroll event: st 617, sh 1020 (gap 3); residual −3, no input → the window expired → drop",
        ];
        now += 301;
        setGeom(scroll(), { scrollTop: 617 });
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();

        // INTENDED: the window is the only variable that changed (contrast P4-A4,
        // same geometry, same provenance, absorbed). Past it, the drop stands.
        expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
          pill: true,
          gap: 3,
          startingMode: "following (tail, gap 0)",
          events,
        });
        expect(scroll().scrollTop).toBe(617);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("P4-A7 — no input + a recent content-RO size change, but the frame leaves the viewport OUTSIDE the 24px tail band: today's drop stands", async () => {
      const { container, scroll } = await mountAfterStreamedChunk();
      const events = [
        "load: maybeRestore pins → following",
        `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
        "streamed chunk: sh 1000→1020, content-RO re-glue → st 620 (a content size change was observed)",
        "net-zero layout frame: shrink 40px above the anchor + grow 40px below → st 580, sh 1020 (gap 40); residual −40, contentDelta 0",
        "scroll event: no input, a size change was observed, but gap 40 is outside the band → drop",
      ];
      setGeom(scroll(), { scrollTop: 580 });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();

      // INTENDED: the observer-evidenced absorption is limited to the in-band
      // pill the defect names; a material no-input scroll-up still drops.
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: true,
        gap: 40,
        startingMode: "following (tail, gap 0)",
        events,
      });
      expect(scroll().scrollTop).toBe(580);
    });

    it("P4-A8 — a no-input GROW frame (content +200, residual −60; the ChatViewEinkEscapeFollow `:311` shape) still drops", async () => {
      const { container, scroll } = await mountFollowingAtTail();
      const events = [
        "load: maybeRestore pins → following",
        `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
        "layout frame: content +200 while the viewport moved 60px above the clamped expectation → st 540, sh 1200 (gap 260); residual −60, contentDelta +200, no content RO",
        "scroll event: no input, a GROW carries no anchoring-churn evidence → drop",
      ];
      setGeom(scroll(), { scrollTop: 540, scrollHeight: 1200 });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();

      // INTENDED: the own-event evidence is a SHRINK (content above the anchor
      // collapsing); a grow keeps the round-0 drop — the `:311` pin's semantics.
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: true,
        gap: 260,
        startingMode: "following (tail, gap 0)",
        events,
      });
      expect(scroll().scrollTop).toBe(540);
    });

    it("P4-A9 — (a) evidence OUTSIDE the band: an input-less scroll-up that leaves the tail band still drops when a content shrink coincides (the e2e \"mid-stream scroll up\" shape)", async () => {
      const { container, scroll } = await mountFollowingAtTail();
      const events = [
        "load: maybeRestore pins → following",
        `clamp→tail scroll event: reached-bottom, baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
        "layout frame: content −100 (a run above collapsing) while an input-less scroll-up moves the viewport to the top → st 0, sh 900 (gap 500); residual −500, contentDelta −100; no content RO yet",
        "scroll event: no input, the event's own shrink is (a) evidence, but gap 500 is outside the band → drop",
      ];
      setGeom(scroll(), { scrollTop: 0, scrollHeight: SH - 100 });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();

      // INTENDED: the tail band bounds BOTH kinds of layout evidence. During a
      // stream a content change next to any given scroll event is the common
      // case, so it cannot vouch for a viewport that moved AWAY from the tail
      // (find-in-page, hash, focus, a navigator jump, a programmatic
      // scroll-away). Captured on the real page: scroll-follow.spec's
      // "mid-stream scroll up still surfaces the Latest button" scrolls to the
      // top right as the turn starts (the content shrank 1528→1413 in that
      // frame); with (a) unbounded the arm absorbed the 1101px scroll-up and
      // re-glued, so ↓ Latest never mounted.
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: true,
        gap: 500,
        startingMode: "following (tail, gap 0)",
        events,
      });
      expect(scroll().scrollTop).toBe(0); // not re-glued
    });

    // ─── P4 follow-up: the layout evidence is SESSION-scoped ─────────────────
    //
    // contentResizeAt / contentShrinkAt are plain variables of the ChatView
    // instance, and App.tsx reuses ONE instance across selection changes (a
    // non-keyed <Show>), so they travel with the component into the entering
    // session unless the session-switch effect resets them — the same
    // cross-session hygiene pendingInputAt, inputBackedAway and einkEscapeAt
    // already get there (pinned for einkEscapeAt by ChatViewEinkEscapeFollow
    // .test.tsx "session switch resets einkEscapeAt", which this mirrors).
    it("P4-A10 — a session switch resets the content-RO stamps: the entering session's first no-input in-band scroll-up is NOT absorbed by the leaving session's content change", async () => {
      // Frozen clock (A6's idiom): the leaving session's chunk stamps
      // contentResizeAt at t0 and the clock never advances, so the window's
      // expiry can never be what keeps Rule A (b) from vouching for the
      // entering session's scroll event — only the reset can.
      let now = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const [sid, setSid] = createSignal(SID);
        const { container, scroll } = await mountAfterStreamedChunk(() => sid());
        const events = [
          "load: maybeRestore pins → following",
          `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`,
          "s1 streamed chunk: sh 1000→1020, content-RO re-glue → st 620 (contentResizeAt stamped in the LEAVING session)",
        ];

        // Switch to s2 (seed + tail-restore). The switch effect's reset block
        // runs here: it clears the geometry baseline and every sibling
        // transient, and must clear the P4 stamps with them.
        const SID2 = "s2";
        extraSids.push(SID2);
        setSid(SID2);
        await flushMicro(); // the sessionId effect runs its reset block
        seedPartless(SID2, "m2");
        await flushMicro();
        setGeom(scroll(), { scrollTop: 0, scrollHeight: SH, clientHeight: PORT });
        flushRaf(); // switch effect's rAF fallback → maybeRestore(s2) tail-pin
        await flushMicro();
        expect(scroll().scrollTop).toBe(SH);
        // The clamp's scroll event at the physical tail — mountFollowingAtTail's
        // last step: reached-bottom, baseline {TAIL, SH, PORT}.
        setGeom(scroll(), { scrollTop: TAIL });
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        events.push("switch → s2: seeded, maybeRestore tail-pin, clamp→tail scroll event: baseline {st 600, sh 1000, ch 400}, following");
        expect(scroll().scrollTop).toBe(TAIL);
        expect(container.querySelector(".jump")).toBeNull(); // following at s2's tail

        // NO content RO in s2 — this session has had no layout frame. The
        // no-input scroll-up at gap 3 carries no evidence of its own
        // (contentDelta 0), so it is A3's shape and must keep the round-0
        // drop. A contentResizeAt leaked from s1's chunk would vouch for it
        // instead: absorbed, re-glued to 600, no pill.
        setGeom(scroll(), { scrollTop: TAIL - 3 });
        events.push("scroll event in s2: st 597, sh 1000, ch 400 (gap 3); residual −3, contentDelta 0, no input, NO content RO in s2");
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        events.push("scroll event: no layout evidence in THIS session → drop");

        // INTENDED: the stamps describe the session whose content the observer
        // measured. The entering session's first scroll is judged on its own
        // (empty) layout history: following drops, the pill mounts at gap 3.
        expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
          pill: true,
          gap: 3,
          startingMode: "following (tail, gap 0)",
          events,
        });
        expect(scroll().scrollTop).toBe(TAIL - 3); // NOT re-glued to the tail
      } finally {
        nowSpy.mockRestore();
      }
    });
  });

  // ─── P4 / S2b — Rule B: the reached-bottom seam ─────────────────────────────
  //
  // The reached-bottom arm re-engaged following over ANY park that is neither a
  // fresh e-ink page write nor an active restore contract — including the
  // input-backed park onScrolled's own scroll-away branch arms. Rule B: an
  // input-backed park is released only by the reader's movement (a residual
  // beyond epsilon: their scroll back down) or an explicit transition
  // (jumpToLatest — the pill — which never passes through this arm). An arrival
  // with NO reader movement that a content shrink evidences is the browser's
  // clamp (a run collapsing until everything fits): the park and its pill stay.
  describe("P4 Rule B — a layout clamp does not re-engage following over an input-backed park (reached-bottom seam)", () => {
    // The collapse-to-fit geometry: scrollHeight 1000 → 300 (≤ PORT: everything
    // fits) and the browser clamps scrollTop 300 → 0.
    const COLLAPSED_SH = 300;

    it("P4-B2 — the clamp scroll event observed BEFORE the observer (the event itself carries the shrink): park + pill survive", async () => {
      const h = await mountFollowingAtTail();
      const { container, scroll, content } = h;
      const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
      await parkReader(h, true, events);

      setGeom(scroll(), { scrollTop: 0, scrollHeight: COLLAPSED_SH });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("collapse-to-fit: sh 1000→300, clamp st 300→0; scroll event FIRST: contentDelta −700, residual 0 → reached-bottom");
      ControllableRO.trigger(content());
      await flushMicro();
      events.push("content-RO (not following, no restored anchor, latch clear): baseline advance only");

      // INTENDED (Rule B via the event's own shrink): the clamp is fully explained
      // by the layout change — no reader movement — so the park survives.
      expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
        pill: true,
        gap: -100,
        startingMode: "not following (input-backed park, gap 300)",
        events,
      });
      expect(scroll().scrollTop).toBe(0);
    });

    it("P4-B3 — the reader's own scroll back down (fresh wheel) re-engages following and RELEASES the park", async () => {
      const h = await mountFollowingAtTail();
      const { container, scroll, content, main } = h;
      const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
      await parkReader(h, true, events);

      main().dispatchEvent(new WheelEvent("wheel", { deltaY: TAIL - UP_TOP, bubbles: true }));
      events.push(`wheel(+${TAIL - UP_TOP}) on .chat-main: pendingInputAt stamped (fresh)`);
      setGeom(scroll(), { scrollTop: TAIL });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push(`scroll event st ${UP_TOP}→${TAIL} (residual +${TAIL - UP_TOP}): reached-bottom by reader movement → re-engage`);
      expect(container.querySelector(".jump")).toBeNull(); // following re-engaged

      // ...and the park is RELEASED: a later system clamp is P4a's case again.
      setGeom(scroll(), { scrollTop: 0, scrollHeight: COLLAPSED_SH });
      ControllableRO.trigger(content());
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("later collapse-to-fit clamp: nothing of the reader's to protect → stays following");
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: false,
        gap: -100,
        startingMode: "following (tail, gap 0)",
        events,
      });
    });

    it("P4-B4 — an explicit jump (the ↓ Latest pill → jumpToLatest) re-engages over the park", async () => {
      const h = await mountFollowingAtTail();
      const { container, scroll, content } = h;
      const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
      await parkReader(h, true, events);

      (container.querySelector(".jump") as HTMLButtonElement).click();
      await flushMicro();
      events.push("pill click → jumpToLatest: explicit re-engage (park released) + pin");
      expect(container.querySelector(".jump")).toBeNull();
      expect(scroll().scrollTop).toBe(SH); // pin() (unclamped in jsdom)

      // The collapse-to-fit afterwards is a no-op re-engage: still following.
      setGeom(scroll(), { scrollTop: 0, scrollHeight: COLLAPSED_SH });
      ControllableRO.trigger(content());
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("collapse-to-fit clamp afterwards: still following");
      expect(pinRecord(container, scroll(), "following (tail, gap 0)", events)).toEqual({
        pill: false,
        gap: -100,
        startingMode: "following (tail, gap 0)",
        events,
      });
    });

    it("P4-B5 — a FRESH TAP on a transcript control (pointerdown, no scroll) followed by the clamp: the park still survives — freshness is not the discriminator", async () => {
      const h = await mountFollowingAtTail();
      const { container, scroll, content, main } = h;
      const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
      await parkReader(h, true, events);

      // The Activity control's tap: pointerdown bubbles from the button to
      // .chat-main, so the input sensor stamps pendingInputAt (FRESH) — exactly
      // like a scroll gesture would. It is not a scroll.
      main().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      events.push("tap on the run's Activity control (pointerdown on .chat-main): pendingInputAt re-stamped (fresh); no scroll input");

      // Collapse-to-fit with the observer FIRST (the real-page order: the content
      // RO runs, then the clamp's scroll event arrives with a zero residual).
      setGeom(scroll(), { scrollTop: 0, scrollHeight: COLLAPSED_SH });
      ControllableRO.trigger(content());
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("collapse-to-fit: sh 1000→300, clamp st 300→0; content-RO (shrink observed) + zero-residual scroll event → reached-bottom");

      // INTENDED: input is fresh, yet nothing moved by the reader — the clamp is
      // layout, not a scroll-back. The park and its pill stay.
      expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
        pill: true,
        gap: -100,
        startingMode: "not following (input-backed park, gap 300)",
        events,
      });
      expect(scroll().scrollTop).toBe(0);
    });

    it("P4-B6 — a scroll back down with STALE input (a touch drag that began more than INPUT_FRESHNESS_MS ago) still re-engages", async () => {
      // A native touch pan stops delivering pointer events once the browser takes
      // the gesture (pointercancel); its scroll events — and a fling's momentum —
      // keep arriving long after the 300ms freshness window. Reader MOVEMENT, not
      // input freshness, is what releases the park.
      let now = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const h = await mountFollowingAtTail();
        const { container, scroll } = h;
        const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
        await parkReader(h, true, events);
        now += 1000; // the drag began long after the last pointer event
        events.push("clock → +1000ms: pendingInputAt is stale");
        setGeom(scroll(), { scrollTop: TAIL });
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        events.push(`scroll event st ${UP_TOP}→${TAIL} (residual +${TAIL - UP_TOP}, stale input): reader movement → re-engage`);
        expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
          pill: false,
          gap: 0,
          startingMode: "not following (input-backed park, gap 300)",
          events,
        });
      } finally {
        nowSpy.mockRestore();
      }
    });

    it("P4-B7 — a decelerating arrival whose last step is within epsilon (no layout shrink) re-engages", async () => {
      const h = await mountFollowingAtTail();
      const { container, scroll } = h;
      const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
      await parkReader(h, true, events);
      setGeom(scroll(), { scrollTop: TAIL - 2 });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      setGeom(scroll(), { scrollTop: TAIL - 1 });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("fling tail: st 598 → 599 (final step +1, within epsilon); reached-bottom, no shrink evidence → re-engage");

      // INTENDED: the shrink evidence (not the residual alone) is what marks a
      // clamp — a reader's final one-pixel step still re-engages.
      expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
        pill: false,
        gap: 1,
        startingMode: "not following (input-backed park, gap 300)",
        events,
      });
    });

    it("P4-B8 — a viewport-grow clamp (bug-2b's scroll-event shape) is not Rule B's clamp: following still re-engages", async () => {
      const h = await mountFollowingAtTail();
      const { container, scroll } = h;
      const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];
      await parkReader(h, true, events);
      // clientHeight 400 → 720: max 280 < scrollTop 300 → the browser clamps.
      setGeom(scroll(), { scrollTop: 280, clientHeight: 720 });
      scroll().dispatchEvent(new Event("scroll"));
      await flushMicro();
      events.push("viewport grow ch 400→720: clamp st 300→280; zero residual, contentDelta 0, NO content shrink → re-engage");

      // INTENDED: Rule B is scoped to content-shrink clamps (the collapse-to-fit
      // mirror defect); the near-tail viewport-grow recovery keeps its contract.
      expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
        pill: false,
        gap: 0,
        startingMode: "not following (input-backed park, gap 300)",
        events,
      });
    });

    it("P4-B9 — a session switch resets contentShrinkAt: the leaving session's shrink does not make a Rule B clamp of the entering session's within-epsilon arrival", async () => {
      // Frozen clock (A10's idiom): the leaving session's shrink stamps
      // contentShrinkAt at t0 and the clock never advances, so CONTENT_CHURN_MS
      // can never expire the stamp — only the switch's reset can clear it.
      let now = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const [sid, setSid] = createSignal(SID);
        const h = await mountFollowingAtTail(() => sid());
        const { container, scroll, content } = h;
        const events = ["load: maybeRestore pins → following", `clamp→tail scroll event: baseline {st ${TAIL}, sh ${SH}, ch ${PORT}}`];

        // s1 (the leaving session): a content SHRINK observed by the content RO
        // while following. The tail re-glues to the smaller tail, and the frame
        // stamps contentResizeAt AND contentShrinkAt — both in s1.
        setGeom(scroll(), { scrollHeight: SH - 60 });
        ControllableRO.trigger(content());
        await flushMicro();
        events.push("s1 content shrink: sh 1000→940, content-RO re-glue → st 540 (contentShrinkAt stamped in the LEAVING session)");
        expect(scroll().scrollTop).toBe(SH - 60 - PORT);
        expect(container.querySelector(".jump")).toBeNull(); // still following

        // Switch to s2 (A10's sequence: seed + tail-restore). The switch effect's
        // reset block runs here; it must clear contentShrinkAt with the rest.
        const SID2 = "s2";
        extraSids.push(SID2);
        setSid(SID2);
        await flushMicro(); // the sessionId effect runs its reset block
        seedPartless(SID2, "m2");
        await flushMicro();
        setGeom(scroll(), { scrollTop: 0, scrollHeight: SH, clientHeight: PORT });
        flushRaf(); // switch effect's rAF fallback → maybeRestore(s2) tail-pin
        await flushMicro();
        expect(scroll().scrollTop).toBe(SH);
        setGeom(scroll(), { scrollTop: TAIL });
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        events.push("switch → s2: seeded, maybeRestore tail-pin, clamp→tail scroll event: baseline {st 600, sh 1000, ch 400}, following");
        expect(scroll().scrollTop).toBe(TAIL);
        expect(container.querySelector(".jump")).toBeNull(); // following at s2's tail

        // Park the reader in s2 (input-backed), then B7's arrival shape with NO
        // content RO in s2 — the entering session has had no shrink of its own.
        await parkReader(h, true, events);
        setGeom(scroll(), { scrollTop: TAIL - 2 });
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        setGeom(scroll(), { scrollTop: TAIL - 1 });
        scroll().dispatchEvent(new Event("scroll"));
        await flushMicro();
        events.push("s2 fling tail: st 598 → 599 (final step +1, within epsilon); reached-bottom, NO shrink in s2 → re-engage");

        // INTENDED: Rule B's shrink evidence belongs to the session whose
        // content shrank. A contentShrinkAt leaked from s1 would — under a
        // clock this frozen, forever inside CONTENT_CHURN_MS — vouch for s2's
        // arrival and keep the park: the pill would outlive a scroll-back that
        // reached the tail.
        expect(pinRecord(container, scroll(), "not following (input-backed park, gap 300)", events)).toEqual({
          pill: false,
          gap: 1,
          startingMode: "not following (input-backed park, gap 300)",
          events,
        });
      } finally {
        nowSpy.mockRestore();
      }
    });
  });
});
