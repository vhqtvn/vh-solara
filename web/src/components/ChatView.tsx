import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, untrack } from "solid-js";
import { ackSession, createSessionWithCertainty, currentVerb, isSending, openSession, projectDir, rootOf, sessionWorking, setSelectedId, setSending, state } from "../sync";
import { draftOwnerKey, markOwnerSessionCreateUnknown } from "../lib/sendActionStatus";
import { setView } from "../ui";
import {
  bottommostReadWithFallback,
  classifyScrollDelta,
  clearReadAnchor,
  getReadAnchor,
  orderAhead,
  setReadAnchor,
} from "../lib/scroll";
import type { ScrollGeometry } from "../lib/scroll";
import { createReadCursorStash } from "../lib/readCursorStash";
import { layoutPx } from "../lib/zoom";
import { findModel, loadModels, migrateModelPick, models, selectionFor } from "../models";
import { loadVersioned, saveVersioned } from "../lib/store";
import { adoptDraftAgent, agents, awaitSendAgent, resolveAgentForSession, selectAgentForSession, selectedAgent } from "../agents";
import { claimQueued, enqueue, escalateQueued, fetchQueue, hasQueueState, migrateLegacyQueue, queueFor, queueMode, removeQueued, resolveQueued } from "../queue";
import { createQueueDrainer } from "../queueDrain";
import { pushHistory } from "../history";
import {
  effectiveInline,
  modelHasVision,
  inlineAttachForced,
} from "../lib/inlineAttach";
import { isSendInFlight } from "../lib/sendSingleFlight";
import { bindBackDismiss } from "../lib/backStack";
import { einkProfile } from "../prefs";
import { isDesktop } from "../layout";
import {
  isEffectivePageMove,
  pageBackward,
  pageForward,
  type PagingGeometry,
} from "../lib/paging";
import PartView, { bindEinkSettleListener, bindEinkEscapeListener } from "./Part";
import ChatTasksStatus from "./ChatTasksStatus";
import { bindChatTail } from "../tailFollow";
import { ChatPagingControls } from "./chat/ChatPagingControls";
import {
  activityCount,
  computeRuns,
  countStepStarts,
  isMultiRow,
  toggleRunOpen,
  type RunView,
} from "./chat/assistantRun";

// scrollEl ResizeObserver "stuck on ↓ Latest" recovery admission window: the
// largest PRE-resize (pinnedGeom) gap-from-bottom for which a pure clientHeight
// GROW (composer shrink / keyboard dismiss) is allowed to re-engage `following`.
// Distinct from nearBottom()'s 24px (which is the strict am-I-at-bottom line)
// and from classifyScrollDelta's 1px epsilon (sub-pixel churn absorb): this is a
// "was the reader still at the tail?" band, deliberately WIDER than nearBottom
// because onScrolled advances pinnedGeom to the post-scroll geometry, so a
// deliberate ~30px one-line scroll-up (just past the 24px line — bug-2b) leaves a
// ~30px baseline gap that 24px would wrongly reject. 64 ≈ a few text lines:
// comfortably admits bug-2b's deterministic 30px nudge (+ the ~10px isolation
// case), comfortably rejects a mid-history reader (~300px — P1-WEB-042 no-yank).
// Absolute (not a viewport fraction): the e2e viewport is intentionally tiny
// (~70px chat-scroll), so a fraction would collapse below the 30px admission.
const RECOVERY_TAIL_GAP = 64;
// busy→idle (turn-finish) recovery admission window: the largest CURRENT gap-
// from-bottom for which a turn finishing is allowed to re-engage `following`.
// Distinct from RECOVERY_TAIL_GAP (which gates RO-based recovery on the PRE-
// resize gap): this gates the busy→idle effect on the CURRENT gap at the moment
// the stream finishes. Under the :1178 race (concurrent composer-grow + content-
// grow spuriously arms the latch), once the stream finishes geometry FREEZES —
// no RO fires to run the RO recovery branches. The busy→idle edge is the last
// reactive event. The gap at that moment is the post-drop drift (content that
// streamed + viewport that shrank after the spurious arm froze scrollTop),
// observed ~96px in the failure trace — comfortably under 200. A mid-history
// reader (~300px, P1-WEB-042) is rejected. Absolute (not a viewport fraction)
// for the same reason as RECOVERY_TAIL_GAP.
const TURN_FINISH_RECOVERY_GAP = 200;
// Max age (ms) of a physical input (wheel/pointer/key) for it to back a
// scroll-away as genuine reader intent (the Approach A input-backed veto —
// see the busy→idle effect). A real wheel produces its scroll event within a
// frame (~16ms); 300ms comfortably admits it while expiring a stale marker
// before a later, unrelated (:1178-style) geometry misclassification can
// misuse it as fake input provenance. No timer is needed — onScrolled reads
// the timestamp and the staleness check naturally rejects an old one. This
// expiry is ALSO the marker's ONLY lifecycle bound: there is deliberately NO
// consume-clear at the end of onScrolled — a continuous gesture (scrollbar
// drag, touch pan, smooth scrollIntoView) fires MANY scroll events from ONE
// pointerdown, and consuming the marker after the first event would strip
// provenance from the rest of the gesture, letting the trusted drift servo
// yank the reader mid-gesture.
const INPUT_FRESHNESS_MS = 300;
// Max age (ms) of a Show-live escape for its swap churn to still be absorbed
// by onScrolled (see the escape-churn branch there). The churn frame in
// question — the held-back chip unmount's shrink clamp + the live engine's
// FIRST flush regrow coalesced into one rendering update — lands within ~a
// frame or two of the tap; under load the first flush's layout can slip a few
// hundred ms later, and 500ms covers that while staying far below any
// post-escape reader action that is NOT already excluded by the input-
// provenance gate (a genuine wheel/key within the window carries fresh input
// and keeps the real drop path).
const EINK_ESCAPE_CHURN_MS = 500;
// P4 (S2b): how long after the contentEl ResizeObserver OBSERVED a content-size
// change a no-input scroll event may be attributed to that layout change (Rule A
// (b) and Rule B's observer-evidenced clamp in onScrolled). The scroll event a
// layout change produces is dispatched within a frame or two of its RO
// delivery — but the frame that needs the voucher often has NO RO of its own: a
// net-zero content frame (a shrink above the anchor paid for by growth below)
// never fires the observer, and a scroll event observed AFTER the observer
// holds a baseline the observer already advanced. Only the ADJACENT stream
// frame can vouch then, and the live stream re-renders at a coalesced ~5fps
// (Part.tsx FRAME_MS = 200), so 300ms = one coalescing period + a slow (30 Hz,
// e-ink) frame of slack. Both consumers are additionally bounded (Rule A: inside
// the 24px tail band, (b) one-shot per observed change; Rule B: zero reader
// residual), so the window cannot widen their reach.
const CONTENT_CHURN_MS = 300;
// Keys that scroll a scroll container when focus is inside it (arrows,
// PageUp/PageDown, Home/End, Space) or activate the focused control
// (Enter/Space — e.g. a navigator dot fired from the keyboard). The
// transcript CONTAINS tabindex=0 elements (ToolPart diff/output panes,
// MessageRow's .msg-perf), so keyboard scroll-nav over .chat-scroll is a REAL
// reader modality, not a moot one — keydown bubbles from those focused
// children up to .chat-main, where the input sensor lives. Tight on purpose:
// unrelated keys (modifiers, plain letters) stamp nothing.
const SCROLL_NAV_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
  "Enter",
]);
import QuestionCard from "./QuestionCard";
import PermissionCard from "./PermissionCard";
import PendingInput from "./PendingInput";
import Icon from "./Icon";
import Spinner from "./Spinner";
import BrandMark from "./BrandMark";
import { pushNotification } from "../notify";
// Slice 3 (intent recovery): the lifecycle store's snapshot — read at send/
// dispatch failure time to tie a /oc proxy 502 to the daemon-observed OpenCode
// death (down_since set) instead of surfacing a generic upstream error.
import { snapshot } from "../opencode-lifecycle";
import { groupParts } from "./chat/MessageParts";
import { MessageRow } from "./chat/MessageRow";
import { createComposerAutocomplete } from "./chat/createComposerAutocomplete";
import { createPromptHistory } from "./chat/createPromptHistory";
import { createComposerPaste } from "./chat/createComposerPaste";
import { createQueueSync } from "./chat/createQueueSync";
import {
  notifyStreamLive,
  setQueueReconcileTrigger,
  clearQueueReconcileTrigger,
} from "../sync/cascade";
import { createAttachments } from "./chat/createAttachments";
import { createQueueRecovery } from "./chat/createQueueRecovery";
import { createSend } from "./chat/createSend";
import { createAmbiguousReplacement } from "./chat/createAmbiguousReplacement";
import { createMessageActions, type MessageActions } from "./chat/createMessageActions";
import { createNavigator } from "./chat/createNavigator";
import { createLoadOlder } from "./chat/createLoadOlder";
import { ChatNavigator } from "./chat/ChatNavigator";
import { Composer } from "./chat/Composer";
import OutboxStorageBanner from "./OutboxStorageBanner";
import {
  markAdmitted,
  reconcileOutboxSession,
  replacementRequestedFor,
  saveGesture,
  type OutboxContextHead,
  type OutboxPayload,
  type OutboxSaveResult,
} from "../lib/outbox";
import { dispatchMode, projectionActive, queuePolicyCapable, refreshDispatchMode } from "../lib/queueDispatchMode";

const draftKey = (sid: string) => "vh.draft." + sid;

export default function ChatView(props: { sessionId: string; draft?: boolean }) {
  let scrollEl: HTMLDivElement | undefined;
  let contentEl: HTMLDivElement | undefined;
  let chatMainEl: HTMLDivElement | undefined;
  // Phase-4 load-older UI: a top sentinel observed by an IntersectionObserver
  // (root: scrollEl) + a "Load older" button fallback. The IO is created in
  // onMount; refs fire before onMount, so the sentinel uses a ref callback that
  // observes itself if the IO already exists. See `onLoadOlder`.
  let topSentinelEl: HTMLDivElement | undefined;
  let loadMoreObserver: IntersectionObserver | undefined;
  const [following, setFollowing] = createSignal(true);
  // Intent latch for the auto-follow self-heal. `following()` flips false for
  // several reasons — a genuine user scroll-up (drop Live, show "↓ Latest"), a
  // content-shrink clamp (system), or a programmatic reposition (restore). Only
  // the first is real user intent to read history. The latch is armed ONLY at
  // the genuine-scroll-away false-flip sites and cleared at every "re-engage"
  // site (jumpToLatest, scroll back to bottom, session switch, restore-to-bottom).
  // The self-heal effect (working() busy edge) then re-engages Live UNLESS the
  // latch is set — so a new turn re-glues a user who happened to lose Live for
  // any non-intent reason, but does NOT yank a deliberate reader.
  //
  // DELIBERATELY NOT cleared on the busy edge itself: "scroll up, then a new
  // turn starts" must keep the reader in place (the stated lifecycle). Clearing
  // on turn-start would re-yank them, defeating the latch.
  const [userScrolledUp, setUserScrolledUp] = createSignal(false);
  // Interaction-scoped follow hold (Approach E). While the operator is actively
  // interacting with the PendingInput blocker card (hover/press/focus/popup-
  // open/pinned-reveal), PendingInput reports `held=true` via onHoldChange and
  // we suppress ONLY the programmatic content-resize re-glue-to-bottom write in
  // the content ResizeObserver below. This is SEPARATE transient state from
  // `following` / `userScrolledUp`: the scroll classifier, the viewport-resize
  // RO, composer grow/shrink handling, and onScrolled are all untouched. The
  // hold is safe because while scrollTop is held steady and content grows, the
  // classifier sees residualUserDelta=0 → intent "none" (never user-scroll-up),
  // so skipping the write does NOT arm userScrolledUp; on release the next cycle
  // still classifies shouldScroll=true and a single re-pin lands cleanly.
  const [holdActive, setHoldActive] = createSignal(false);
  // ── E-ink viewport paging + reading intent (UX Slice 1) ──────────────────
  // Under the e-ink profile an EFFECTIVE page/turn/jump action establishes
  // PERSISTENT reading intent by adapting this component's existing follow
  // machine — NO parallel controller. `readingParked` is the reading-mode
  // marker those actions arm (and every re-engage site clears, mirroring
  // `userScrolledUp`'s lifecycle): it (a) keeps a page write that lands at
  // the tail in READING mode (Next-at-tail stays reading — the "↓ Latest"
  // pill or the bar's Latest is the only resume), and (b) gates the static
  // "New below" chip for a deliberate history reader during streaming.
  // GATING BOUNDARY (accurate claim): the marker has NO OFF-observable
  // effect — under OFF it may still be armed by genuine reader actions
  // (a mid-history restore, an input-backed scroll-away), but its only
  // consumers are ON-only: the chip never mounts under OFF, and the
  // reached-bottom suppression additionally requires a fresh pagingWriteAt,
  // which only profile-gated page/turn actions stamp.
  const [readingParked, setReadingParked] = createSignal(false);
  // ms timestamp of the last effective page/turn/jump WRITE; onScrolled's
  // reached-bottom re-engage suppresses for our own writes within the same
  // INPUT_FRESHNESS_MS window (a genuine reader scroll back to the bottom
  // carries no fresh page write and still re-engages).
  let pagingWriteAt = 0;
  // messages().length captured at park time — the baseline for the "New
  // below" arrival count (message-boundary updates only, never per token).
  let parkedAtMsgCount = 0;
  // Meaningful-arrival refresh for the chip (part settle / held-back chip
  // mount — the settle-lifecycle bridge ticks these, NOT streamed tokens).
  const [arrivalTick, setArrivalTick] = createSignal(0);
  // Parked-geometry refresh (page writes + parked scroll events) so the
  // chip's off-tail check re-evaluates as the reader moves.
  const [readingTick, setReadingTick] = createSignal(0);
  // Hide the transcript until it's positioned for the current session, so the
  // initial scroll jump (top → restored/bottom) is never painted — switching
  // sessions reveals the content already in place instead of flashing.
  const [ready, setReady] = createSignal(false);
  // Bumped each time the content ResizeObserver re-pins to the bottom while
  // following. The reactive ack effect (below) reads this so it re-evaluates
  // nearBottom() after a RO re-pin — otherwise a transient nearBottom()==false
  // at the moment unread is armed (lazy-hydration growing the transcript past
  // the last pin) makes the effect bail, and since nearBottom() is a plain DOM
  // read (not a signal) the effect never re-runs even after the RO re-glues.
  const [repinTick, setRepinTick] = createSignal(0);
  // Loading overlay for the switch → ready window (large sessions): a non-draft
  // session whose transcript is still being positioned hides `.chat-content`
  // (opacity:0 until `ready`), so a heavy render leaves a blank area. This shows
  // a cheap spinner sibling instead. Delayed ~150ms so a near-instant switch
  // (ready flips within a frame or two) never flashes the indicator; the timer
  // is cancelled whenever `ready` flips back to true.
  const [showLoading, setShowLoading] = createSignal(false);
  const [input, setInput] = createSignal("");
  // Per-session in-flight guard (lives in the sync store, not this reused
  // component) so a send that hangs on one session never blocks another.
  const sending = createMemo(() => isSending(props.sessionId || "draft"));
  // Enqueue-in-flight guard — DISTINCT from `sending` above (the DISPATCH guard
  // in the sync store, owned by queueDrain/shell). True ONLY while the enqueue
  // POST for this session is pending (up to 12s on a slow/hung network), NOT
  // while an agent turn or queue dispatch is running. Drives the Send button's
  // `disabled` + the sending animation so the operator sees the tap register
  // immediately and re-taps are dropped (per-session single-flight).
  //
  // Keying: for a LIVE session the memo reads the live id (=== props.sessionId)
  // and the guard in send() engages that same id. For a DRAFT (props.sessionId
  // === "") the memo reads "draft" — and because the live id isn't known until
  // ensureSession() resolves, send() ALSO engages "draft" synchronously at tap
  // time (wrapping ensureSession in runSendSingleFlight("draft", …)) so the
  // draft button pulses the INSTANT Send is tapped, then transitions to the
  // live id for the enqueue (see send()). See lib/sendSingleFlight.ts —
  // sendText must NOT touch the sync store's setSending (it would stall the
  // drain effect), so this is a separate signal.
  const sendInFlight = createMemo(() => isSendInFlight(props.sessionId || "draft"));
  // Whether send() can resolve an agent + model right now — the single hinge for
  // the disabled Send button AND the send() guard. agents() must be loaded
  // (the evidence resolver pends while the list is empty — send() would just
  // wait out its gate), and a model must be resolvable for this session —
  // mirroring sendText's own check
  // (selectionFor(id) present, else the catalog must be loaded so models()[0]
  // exists). Once agents/models load this clears automatically: the grayed-out
  // Send re-enables with no extra wiring. Agent-evidence waits beyond this
  // hinge are handled by send()'s bounded awaitSendAgent gate.
  const readyToSend = createMemo(() =>
    agents().length > 0 && (models().length > 0 || !!selectionFor(props.sessionId)),
  );
  // The hidden file-picker <input> ref. Bound in JSX below and passed to the
  // createAttachments factory (C6) as an accessor so addFiles can clear it
  // after a pick (re-pick of the same file). The attachment signals/state moved
  // to createAttachments; ChatView keeps this DOM ref because JSX owns it.
  let fileInputRef: HTMLInputElement | undefined;

  // Load (or switch to) this session's history (drafts have no server session).
  createEffect(() => {
    if (!props.draft && props.sessionId) void openSession(props.sessionId);
  });

  // In a draft, keep the model synced to the selected agent's configured model
  // so a new session starts on the agent's model (applies to "" = the default).
  // Track only the inputs that should re-apply it (the draft flag, the selected
  // agent, and the agent list finishing its load); run the apply UNTRACKED so its
  // internal signal reads (notably pushRecent, which reads AND writes recentKeys)
  // don't become dependencies — that read→write on a fresh array each run made
  // the effect retrigger itself into a stack overflow.
  createEffect(() => {
    if (!props.draft) return;
    const agent = selectedAgent();
    agents(); // re-apply once the agent list (and its model) has loaded
    untrack(() => selectAgentForSession("", agent));
  });

  const sm = () => state.messages[props.sessionId];
  // True once the real message snapshot has been delivered for this session.
  // openSession pre-reserves a truthy-but-empty slot, so sm() truthiness alone
  // can't tell "still loading" from "genuinely empty" — this flag does. Mirrors
  // maybeRestore's order-length guard below (~:591-595) and drives the
  // transcript empty/loading discriminator at the bottom of the render.
  const delivered = () => !!state.messagesDelivered[props.sessionId];
  // messageFailed: the active-session background hydration emitted
  // messages.error and the daemon left the session UNLOADED (it retries on next
  // selection/reconnect). The reveal gate falls back to this so a failed
  // hydration reveals whatever partial content was streamed instead of wedging
  // forever on a blank loading state (messages.loaded never arrives on failure).
  const messageFailed = () => !!state.messagesError[props.sessionId];
  // revealed: the VISUAL transcript reveal gate. This is the O2 fix for the
  // "transcript grows top-down" symptom: a large session's Slice-C async
  // hydration streams a PARTIAL snapshot (messagesDelivered=false) followed by
  // message.*/part.* deltas and finally messages.loaded. Without this gate the
  // transcript populated progressively while already visible. `revealed` holds
  // the .chat-content opacity:hidden + loading overlay up until the transcript
  // is BOTH positioned (ready, for scroll-restore geometry) AND fully delivered
  // (delivered) — or the fetch failed (messageFailed), in which case we show
  // the partial content with an error hint rather than hanging on loading.
  // `ready()` semantics are intentionally left UNTOUCHED (it still drives
  // scroll-restore, self-heal, and ack timing); `revealed` is a separate,
  // purely-visual gate layered on top.
  // Transient tail-drop guard on the rendered LIST. openSession pre-reserves a
  // truthy-but-empty messages[id] slot (delivered()=false) the instant a session
  // is selected, so switching to a never-viewed session makes this memo compute
  // [] for one frame → the <For> below unmounts the OUTGOING transcript's rows.
  // That sub-frame empty flash is flagged as a tail "drop" by the
  // session-completion e2e's strict sampler (it polls every mutation). This is
  // the SAME cold-open gap the revealedOnce opacity latch above was built for
  // (messagesDelivered=false during a cold re-snapshot); the latch only protected
  // the .ready opacity class, not the rendered rows. This extends the same hold
  // to the <For> list: while the entering session is still cold-opening (not
  // delivered, not failed) and the computed list is empty, KEEP the previous
  // transcript mounted instead of flashing to empty. Released the instant the
  // new session delivers/errors; stays [] for a genuinely-empty settled session
  // or when there was no prior transcript (first-ever cold-open).
  //
  // The memo returns the list TOGETHER WITH the session that owns it: the
  // selected session, except during the hold, when it is the session whose
  // transcript is being held. `messages` re-exposes just the list (array
  // identity preserved across a hold, exactly as before); `listSessionId` is
  // what the assistant-run disclosure state is namespaced by, so rows that
  // are merely HELD on screen keep reading their own session's state.
  interface MessageList {
    sid: string;
    list: any[];
  }
  const messageList = createMemo((prev: MessageList | undefined) => {
    const s = sm();
    const next = s ? s.order.map((id) => s.byId[id]) : [];
    const sid = props.sessionId;
    if (next.length > 0 || delivered() || messageFailed() || !prev?.list?.length) return { sid, list: next };
    return prev;
  });
  const messages = createMemo(() => messageList().list);
  const listSessionId = createMemo(() => messageList().sid);
  // P1-WEB reveal-gate latch (O1 collapsed-frontier): once a session has
  // LEGITIMATELY revealed (positioned + delivered/failed), keep it revealed
  // while it stays positioned and populated even if delivered() transiently
  // drops — which happens when a resync/reconnect re-snapshots the session
  // (applySessionSnapshot sets messagesDelivered=false on a cold re-snapshot). The
  // base gate below is what FIRST reveals; the latch only prevents a transient
  // delivered drop from re-stranding an already-shown transcript behind the
  // opacity:0 overlay. It is per-session (set only when base fires for THIS sid)
  // and gated on ready() AND a non-empty order, so it never fires during the
  // slow-session partial-hydration window the reveal-gate.spec e2e guards
  // (there the base gate is false for ~900ms → the latch stays empty → the
  // overlay stays up). Armed by the latch effect near the switch effect.
  const [revealedOnce, setRevealedOnce] = createSignal<string>("");
  const revealed = createMemo(
    () =>
      (ready() && (delivered() || messageFailed())) ||
      (revealedOnce() === props.sessionId && ready() && messages().length > 0),
  );
  // Chat navigator: a faint strip of markers (one per user turn) on the right
  // edge — click to jump. Cheap: just markers + a tooltip, no rendered minimap.
  // Logic lives in ./chat/createNavigator and is rendered by <ChatNavigator>;
  // the controller exposes scheduleActiveTurn / measureNavCap, which this view
  // calls from its scroll / content-RO / scrollEl-RO callbacks below. cssEsc is
  // shared with this view's own [data-mid] scroll/anchor logic, so it stays here
  // and is injected into the controller (single source of truth).
  const cssEsc = (id: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id);
  const navigator = createNavigator({
    messages,
    scrollEl: () => scrollEl,
    cssEsc,
    // E-ink paging (UX Slice 1): an effective INSTANT (profile ON) turn jump
    // establishes persistent reading intent — same contract as a page action.
    // Profile OFF never invokes this (jumpToMsg gates on einkProfile()).
    onInstantJump: (from) => establishReadingIntent(from),
  });

  const pendingPermissions = createMemo(() => Object.values(state.permissions[props.sessionId] || {}));
  const pendingQuestions = createMemo(() => Object.values(state.questions[props.sessionId] || {}));
  // True when there is any active blocker (question OR permission) for this
  // session. The blocker jump pill (PendingInput) wins over the "↓ Latest" pill
  // — "↓ Latest" is suppressed while a blocker is active so the two never
  // coexist. In practice an OpenCode session blocks on one item at a time, so
  // this is usually exactly one card.
  const blockerActive = createMemo(() => pendingQuestions().length + pendingPermissions().length > 0);

  // A child/subagent session (spawned by a `task` tool) cannot be prompted
  // directly — like opencode web, we disable the composer and offer a jump back
  // to the parent session.
  const parentId = createMemo(() => (props.draft ? undefined : state.sessions[props.sessionId]?.parentID));
  const isChild = createMemo(() => !!parentId());
  function openParent() {
    const pid = parentId();
    if (pid) {
      setSelectedId(pid);
      void openSession(pid);
    }
  }

  // Model selection (per session) + its variants.
  const sel = createMemo(() => selectionFor(props.sessionId));
  const curModel = createMemo(() => {
    const s = sel();
    if (!s) return undefined;
    // Show the selected model even if it isn't in the connected catalog (e.g. a
    // provider that's configured but whose list we don't have) — fall back to a
    // minimal ref showing the model id, so it never reads "Select model" when a
    // model is in fact selected.
    return (
      findModel(s.providerID, s.modelID) ?? {
        providerID: s.providerID,
        modelID: s.modelID,
        provider: s.providerID,
        name: s.modelID,
        label: `${s.providerID} / ${s.modelID}`,
        variants: [],
      }
    );
  });
  const [modelDialog, setModelDialog] = createSignal(false);
  // Variant dropdown value, normalized: "" (the "default" option) unless the
  // session's persisted variant is actually one this model offers — otherwise a
  // stale/literal variant (e.g. "default") matched no option and the control
  // read "Select…" instead of auto-selecting the model default.
  const curVariant = createMemo(() => {
    const v = sel()?.variant;
    return v && curModel()?.variants?.includes(v) ? v : "";
  });

  // "Working" = the session is busy (shared with the sidebar spinner so they
  // always agree). See sessionWorking() — it trusts the server's subtreeBusy
  // facet for resident tree nodes, with a self-only activity fallback otherwise.
  const working = createMemo(() => sessionWorking(props.sessionId));
  // Honest verb for the Working pill ("Reading parser.go · 4s", "Thinking · 3s",
  // "Waiting for approval · 8s"). Derived in selectors (currentVerb) so the
  // sidebar can reuse it later; the selector is clock-free, so the elapsed
  // timer ticks here (1s, mirroring ReasoningPart) and only while the pill shows.
  const verb = createMemo(() => currentVerb(props.sessionId));
  const [verbNow, setVerbNow] = createSignal(Date.now());
  createEffect(() => {
    if (!working() || !verb()) return;
    const t = setInterval(() => setVerbNow(Date.now()), 1000);
    onCleanup(() => clearInterval(t));
  });
  // Self-heal: when a new turn starts or a busy session resumes (working() goes
  // false→true), re-engage Live and re-glue to the bottom — UNLESS the user
  // deliberately scrolled up to read history (intent latch). Before this, any
  // Live loss was permanent until manual scroll-back: following() had no engage
  // site on turn-start/resume (only open/switch/Latest/scroll-back/maybeRestore
  // engaged it), so a coincident content-shrink clamp or RO guard trip during
  // reasoning/tool-block settling dropped Live for the rest of the turn.
  //
  // Edge tracking uses a hand-rolled prev cursor (not Solid's on(prev)) so we
  // can hold the cursor until ready(): during initial scroll-restore working()
  // may already be true (a resumed busy session) and we must NOT re-pin before
  // maybeRestore has positioned the viewport. Returning before updating
  // prevWorking means the first ready() flip still delivers the busy edge.
  // Gated on ready() (reads it as a dep) to mirror the viewport-shrink re-pin.
  let prevWorking = false;
  createEffect(() => {
    const w = working();
    if (!ready()) return; // hold edge cursor until positioned
    const edge = !prevWorking && w;
    prevWorking = w;
    if (edge && !userScrolledUp()) {
      setFollowing(true);
      pin();
    }
  });
  // Resume re-engage: while the tab is hidden the browser throttles timers but
  // Solid reactivity + layout still run, so a turn can settle (raw md-stream →
  // compact MarkdownHtml swap, a shrink) and new content can regrow it. RO
  // callbacks are NOT delivered while hidden — they queue and coalesce, then
  // deliver a single one on resume. If an intermediate settle-shrink clamped
  // scrollTop DOWN and content then regrew so the NET scrollHeight is back near
  // its pre-hidden value, the queued RO below would measure against a stale
  // baseline and mis-classify the clamp as a genuine user scroll-up —
  // setFollowing(false)+latch armed — which the self-heal cannot recover (it
  // needs a working() edge or a cleared latch). Live would stay dead until
  // manual scroll-back / Latest click / a new turn.
  //
  // visibilitychange dispatches before the rendering step where the queued RO
  // delivers, so re-pin here to refresh the geometry baseline (pinnedGeom) to
  // the CURRENT post-hidden state first: the reducer then sees residual within
  // epsilon and re-pins cleanly instead of tripping on the stale pre-hidden
  // baseline. Gated on ready() + !userScrolledUp() to mirror the self-heal
  // (won't yank a genuine reader who deliberately scrolled up during/after
  // backgrounding).
  const onVisibleReengage = () => {
    if (document.visibilityState !== "visible") return;
    if (!ready() || userScrolledUp()) return;
    setFollowing(true);
    pin();
  };
  document.addEventListener("visibilitychange", onVisibleReengage);
  onCleanup(() => document.removeEventListener("visibilitychange", onVisibleReengage));
  const verbElapsed = createMemo(() => {
    const v = verb();
    if (!v || !v.startMs) return "";
    const secs = Math.max(0, Math.round((verbNow() - v.startMs) / 1000));
    return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
  });
  // Verb-only (stable) label for the live region's aria-label. Intentionally
  // excludes the elapsed timer: the .working element is aria-live="polite", so
  // mutating its accessible name once per second (the verbNow 1s ticker) would
  // announce every tick. Announcing only on verb transitions keeps screen
  // readers quiet between meaningful state changes; the ticking elapsed span is
  // aria-hidden in the markup below.
  const workingAriaLabel = createMemo(() => {
    const v = verb();
    if (!v) return "Working";
    const subj = v.subject ? ` ${v.subject}` : "";
    return `${v.verb}${subj}`;
  });
  // Assistant-run grouping (design O3 — docs/ai/chat-activity-grouping.md).
  // ONE disclosure state per TURN, owned HERE (hazard H3) and keyed by the
  // session plus the row's disclosure key — `p:<parentID>` for an assistant
  // row that carries one (obligation d), `m:<message id>` otherwise, and
  // NOTHING else (assistantRun.RunSlot.key). A turn you collapsed stays
  // collapsed across EVERY membership churn, because its key cannot change: a
  // row's parentID cannot. The traces are enumerated and pinned in the doc
  // ("The key cannot change — the pinned traces"): an older-row prepend, a
  // head removal, revert → unrevert, a split, a merge, a mid-stream append,
  // evict + rehydrate, and a session switch and back. The non-contiguous
  // blocks of one turn read the SAME state by design.
  // STORAGE: absent = expanded (the default), so an entry exists ONLY while
  // its turn is collapsed — collapsing stores `false`, expanding REMOVES the
  // entry (assistantRun.toggleRunOpen, the one writer). The record holds the
  // currently-collapsed turns, not one entry per toggled turn. It is never
  // pruned by membership (a collapsed turn of a session that is off screen
  // keeps its entry until the view unmounts): dropping it is exactly what
  // would re-expand the turn on a switch back. Plain component state — no
  // timers, dies with this ChatView instance.
  const [runOpen, setRunOpen] = createSignal<Record<string, boolean>>({});
  // Namespaced by the session that OWNS the rendered list, not by
  // props.sessionId: during the cold-open hold the rows on screen belong to
  // the previous session. They keep READING that session's state, and a
  // toggle on a held row WRITES to that same namespace — never to the
  // entering session's, even when both carry one disclosure key.
  const runStateKey = (key: string) => `${listSessionId()}|${key}`;
  // Membership: computeRuns is the ONLY authority (hazard H1). It reads just
  // each row's info (role / parentID / error / summary), so this memo re-runs
  // on list changes and info edits — never on streaming part content. It is
  // a pure function of the list: no memory, nothing minted or carried.
  const runs = createMemo(() => computeRuns(messages()));
  // Facts only a MULTI-row run needs from above its own rows: whether any row
  // has an activity group (the head hoists the single control outside
  // Deferred — obligation e), the run's total activity count, and the step
  // numbering base. Two scopes to keep straight:
  //   - WHAT is counted: one CONTIGUOUS run (a block), never the whole turn.
  //     The count badges that block's own rows, and the base restarts at 0 in
  //     every block — a turn split by a summary numbers "Step 1" again in its
  //     second block. Two blocks of one turn share the disclosure key, not
  //     these facts.
  //   - WHAT a re-run costs: the loop VISITS every slot (cheap — one or two
  //     field reads per standalone / single-row slot) and scans parts for the
  //     multi-row runs ONLY, so those are the only rows whose parts this memo
  //     tracks. A streaming part-add in a single-row run does not re-run it
  //     at all; in a multi-row run it costs one pass over all rows' slots
  //     plus a parts walk of the (few) multi-row runs.
  const runFacts = createMemo(() => {
    const out = new Map<number, { hasActivity: boolean; count: number; bases: number[]; steps: number }>();
    const slots = runs();
    const msgs = messages();
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot.position === "standalone" || slot.size <= 1) continue;
      // Facts are per CONTIGUOUS block, keyed by its head row: two blocks of
      // one turn share the disclosure key, not their activity counts.
      const head = i - slot.index;
      let f = out.get(head);
      if (!f) out.set(head, (f = { hasActivity: false, count: 0, bases: [], steps: 0 }));
      f.bases[slot.index] = f.steps;
      for (const it of groupParts(msgs[i])) {
        if (it.kind === "activity") {
          f.hasActivity = true;
          f.count += activityCount(it.parts);
        }
      }
      f.steps += countStepStarts(msgs[i]);
    }
    return out;
  });
  const runView = (i: number): RunView => {
    const slot = runs()[i] ?? { key: "m:?", position: "standalone" as const, index: 0, size: 1 };
    // runFacts is keyed by a multi-row block's head row (see above).
    const f = isMultiRow(slot) ? runFacts().get(i - slot.index) : undefined;
    return {
      slot,
      stepBase: f?.bases[slot.index] ?? 0,
      hasActivity: !!f?.hasActivity,
      count: f?.count ?? 0,
      open: runOpen()[runStateKey(slot.key)] ?? true,
    };
  };
  const toggleRun = (i: number) => {
    const slot = runs()[i];
    if (!slot) return;
    const k = runStateKey(slot.key);
    setRunOpen((prev) => toggleRunOpen(prev, k));
  };

  function nearBottom() {
    return scrollEl
      ? scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 24
      : true;
  }
  // Dual-axis scroll geometry snapshot at the last programmatic position.
  // Records scrollTop + scrollHeight + clientHeight so classifyScrollDelta can
  // decompose content-delta + viewport-delta + clamp and treat genuine user
  // scroll-intent as the RESIDUAL. The single-axis "shrank" boolean it replaces
  // mis-classified the composer grow/shrink autoscroll deadlock (typing grows
  // the textarea → viewport shrinks in the same frame content grows). Sentinel
  // {-1,-1,-1} means "no valid snapshot yet".
  let pinnedGeom: ScrollGeometry = { scrollTop: -1, scrollHeight: -1, clientHeight: -1 };
  // (b) non-recovery fix: was the intent latch last armed by the contentEl RO's
  // own classification (system-driven, eligible for the recovery branch below)
  // vs a genuine user scroll (onScrolled, never yanked)? Set true at the
  // contentEl RO arm site, false at the onScrolled arm site. Stale-true across a
  // session switch was a yank hazard (the scrollEl RO recovery branch fires on
  // !following() and has no restoredAnchorId guard), so BOTH latch fields are
  // reset in the session-switch effect below; intra-session, a following()
  // frame takes the tail branch so the recovery branch never runs, and the flag
  // is re-written fresh at every arm.
  let contentROArmedLatch = false;
  // (b) non-recovery fix: the PRE-arm viewport gap, captured at the system-driven
  // arm site (contentEl RO) BEFORE the common tail advances pinnedGeom to the
  // (now large) post-arm geometry. The recovery gates below check preArmGap, not
  // the post-arm pinnedGeom gap, because the spurious arm fires INSIDE a frame
  // whose geometry already changed (content grew + composer grew) — by the next
  // frame pinnedGeom holds that large gap and would wrongly reject recovery.
  // Reset to Infinity at the genuine-user-scroll arm and after each recovery.
  let preArmGap = Infinity;
  // busy→idle recovery for a system-driven arm. The RO recovery branches below
  // (contentEl RO + scrollEl RO) only fire on geometry CHANGES. But under the
  // :1178 race (concurrent composer-grow + content-grow spuriously arms the
  // latch), the stream can FINISH almost immediately after the arm — geometry
  // then FREEZES (gap stays off-tail) and no RO callback fires to run the
  // recovery. The busy→idle edge (working() true→false) is the last reliable
  // reactive event. The gate is geometric (gap < TURN_FINISH_RECOVERY_GAP) so it
  // cannot be defeated by the :1178 misclassification (an earlier flag-based
  // attempt gave 5/40 — the misclassification set that flag too). The geometric
  // gate alone yanked ANY <200px reader including a deliberate one, so Approach A
  // adds the input-backed veto (inputBackedAway, declared just below) to skip the
  // yank when the off-tail position was caused by genuine wheel/pointer/key input —
  // which the :1178 race (geometry-only) cannot fabricate. See the veto decl +
  // the onMount input listeners for the full mechanism.
  let prevWorkingEnd = false;
  // Approach A — input-backed veto for the busy→idle recovery below. The
  // geometric TURN_FINISH_RECOVERY_GAP gate alone cannot tell a system-driven
  // ~96px drift (the :1178 race — recover) from a genuine ~96px scroll-up (a
  // deliberate reader — must NOT yank). The discriminator is PHYSICAL INPUT
  // provenance: the :1178 race is geometry-only (composer autosize + a streamed
  // chunk fire no input over the viewport), while a deliberate scroll-up has
  // real input. `pendingInputAt` is stamped by the input listeners on the chat
  // viewport REGION (.chat-main — the scroll container AND its overlays; see
  // the onMount sensor block) and read by onScrolled's user-scroll-away branch
  // to arm `inputBackedAway`, by the contentEl RO's read-mode correction, and
  // by onScrolled's drift servo. The geometry classifier cannot fabricate
  // input provenance, so the :1178 misclassification — which reaches onScrolled
  // as a bogus user-scroll-up — does NOT arm the veto (pendingInputAt is
  // stale/0), leaving the geometric recovery intact. `inputBackedAway` mirrors
  // userScrolledUp's lifecycle: armed on a genuine scroll-away, cleared at every
  // re-engage (reached-bottom, jumpToLatest, the RO-recovery branches, session
  // switch). DELIBERATELY NOT cleared at busy→idle: it persists so a reader who
  // stays off-tail across several turns is never yanked by a later turn's finish.
  // (An earlier flag-based attempt gated on onScrolled's own classification and
  // gave 5/40 — the :1178 misclassification set that flag too; sourcing the
  // signal from real input events OUTSIDE onScrolled is what defeats it.)
  let pendingInputAt = 0; // ms timestamp of the last physical input over the chat viewport region; 0 = none
  let inputBackedAway = false; // durable: the current off-tail episode is input-backed
  // P4 (S2b): the last content-size change the contentEl ResizeObserver
  // OBSERVED (or consumed; Rule A (b) zeroes contentResizeAt on use), and the
  // last one that shrank the content (ms timestamps; 0 = none).
  // Stamped in that observer against the geometry baseline BEFORE any
  // branch advances it, so they describe the layout frame itself. onScrolled
  // reads them as layout evidence the geometry classifier cannot supply: a
  // scroll event observed BEFORE the observer still holds the pre-layout
  // baseline (its own contentDelta shows), while one observed AFTER it holds a
  // baseline the observer already advanced (only the stamp shows). Consumers:
  // Rule A (b) — a no-input scroll-away right after an observed change is that
  // change's scroll-anchoring churn (in-band only; one-shot: contentResizeAt is
  // consumed on use) — and Rule B — a zero-residual bottom contact right after
  // an observed SHRINK is the browser's clamp, not the reader's scroll-back.
  let contentResizeAt = 0;
  let contentShrinkAt = 0;
  createEffect(() => {
    const w = working();
    if (!ready()) return;
    const endEdge = prevWorkingEnd && !w;
    prevWorkingEnd = w;
    if (endEdge && scrollEl) {
      const gap = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
      // Recover a system-driven drift (the :1178 race). The input-backed veto
      // (Approach A) prevents yanking a deliberate reader: inputBackedAway is
      // armed only when fresh wheel/pointer/key input correlates with the scroll-away,
      // which the :1178 geometry misclassification cannot produce. When the veto
      // is set we leave following=false and the reader in place (NOT cleared here
      // — see the decl above).
      // Restore-contract gate (C-F1, third yank behind the restore contract):
      // a reader RESTORED at a stored anchor can sit inside this recovery's
      // admission band (gap < 200) with no genuine user scroll — the anchor
      // lands near the content bottom on unsettled hydration layout — and an
      // in-flight turn finishing would yank them off the anchor to the tail,
      // with the resulting reached-bottom classification clearing the stored
      // anchor for good.
      //
      // Gates on restoredAnchorId (NOT just anchorServoArmed): the servo flag
      // is additionally cleared by SYSTEM-driven events during the post-restore
      // hydration window — onScrolled's user-intent branch (a browser
      // insert-anchoring down-move classified as user-scroll-down in read mode,
      // captured as residual ≤ concurrent contentDelta) and the untrusted drift
      // servo — so anchorServoArmed alone is defeasible exactly when the reader
      // has NOT acted (e2e-measured: TURNFIN gap=55, servo=false, no input).
      // restoredAnchorId is the durable restore-contract marker: it is set with
      // the servo at the anchor positioning and cleared ONLY by endAnchorServo
      // (a genuine re-engage — reached-bottom, "↓ Latest", a recovery), so it
      // spans every state where the restore still owns the viewport. Genuine
      // reader scrolls keep their existing protection here via the
      // inputBackedAway veto (tests 17b/17c), independent of this gate; the
      // restored reader's escapes — "↓ Latest" or the reader's first
      // genuine user scroll back to the bottom — both clear
      // restoredAnchorId and re-enable this recovery.
      if (gap < TURN_FINISH_RECOVERY_GAP && !inputBackedAway && !restoredAnchorId) {
        setFollowing(true);
        setUserScrolledUp(false);
        setReadingParked(false); // re-engage ended reading mode
        contentROArmedLatch = false;
        preArmGap = Infinity;
        endAnchorServo(); // re-engage following ⇒ anchor servo state is stale, drop it
        pin();
      }
    }
  });
  // Read-mode logical anchor tracking: the data-mid id we restored to and its
  // content-coordinate offset at restore/pin time, so a grow/shrink ABOVE the
  // viewport that overflow-anchor:auto failed to track can be corrected
  // mechanically (measured anchorDelta) instead of being mistaken for user
  // intent during hydration / load-more.
  let restoredAnchorId: string | undefined;
  let restoredAnchorOffset = -1;
  // The anchor's viewport-relative top at the last accepted instant (NaN =
  // untracked). onScrolled's trusted drift servo corrects browser
  // partial-tracking against it; user-backed events re-baseline it. See the
  // baseline-pair comment in onScrolled for the full mechanics.
  let restoredAnchorVtop = NaN;
  // Restore-contract servo: TRUE from maybeRestore's anchor positioning
  // until the reader's FIRST fresh physical input (wheel/pointer/key) — exactly
  // the window where the product promises "reload lands you ON the anchor".
  // While armed, corrections are ABSOLUTE (hold the anchor at the
  // restore-captured vtop), because the incremental chain (anchorDelta +
  // scroll-event servo) can only PRESERVE whatever offset existed at each
  // baselining instant — a browser partial-tracking error captured at any
  // such instant is defended forever (observed −103/+40px residuals). The
  // first user input disarms it permanently; afterwards the incremental
  // regime owns the viewport and a reader is never yanked.
  let anchorServoArmed = false;
  // Tear down the WHOLE restored-anchor servo state (armed flag + anchor id +
  // content-offset baseline + viewport-top baseline), not just the armed flag.
  // Every transition back INTO following — jumpToLatest, reached-bottom, the
  // busy→idle / RO recoveries — must clear all of it: leaving a stale
  // restoredAnchorId/Vtop behind while following=true lets a LATER
  // system-driven following-drop (the :1178 composer-grow misclassification)
  // measure the abandoned anchor against the stale baseline and yank the tail
  // reader (the vtop baseline is otherwise only re-baselined while
  // !following(), so it goes stale for exactly as long as the reader follows).
  // The session-switch effect uses this too. restoredFor is deliberately NOT
  // touched (it is the restore-once lock, not servo state).
  function endAnchorServo() {
    anchorServoArmed = false;
    restoredAnchorId = undefined;
    restoredAnchorOffset = -1;
    restoredAnchorVtop = NaN;
  }
  function geom(el: HTMLElement | undefined): ScrollGeometry {
    if (!el) return { scrollTop: -1, scrollHeight: -1, clientHeight: -1 };
    return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  }
  // Anchor's top edge in content (scroll) coordinates. Shifts exactly by the
  // amount of content added/removed above it → the read-mode anchorDelta.
  function anchorContentOffset(el: HTMLElement): number {
    if (!scrollEl) return -1;
    // The gBCR difference is in viewport px under UI zoom (CSS `zoom` on :root;
    // see lib/zoom) while scrollTop is zoomed-layout px — convert the
    // difference once here so the returned content offset (and the
    // anchorDelta the content RO derives from it) is layout px at any zoom.
    return layoutPx(el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top) + scrollEl.scrollTop;
  }
  function pin() {
    if (!scrollEl) return;
    scrollEl.scrollTop = scrollEl.scrollHeight;
    pinnedGeom = geom(scrollEl); // clamped value + content/viewport size at pin time
  }
  function jumpToLatest() {
    setFollowing(true);
    setUserScrolledUp(false); // user explicitly chose to follow again
    setReadingParked(false); // ...and explicitly ended reading mode
    inputBackedAway = false; // Approach A: explicit re-engage clears the veto
    pendingInputAt = 0;
    endAnchorServo(); // explicit jump = restore contract AND anchor state ended
    pin();
  }

  // ── E-ink paging actions (UX Slice 1; all entry points profile-scoped) ───
  // establishReadingIntent: arm READING mode for an already-performed
  // effective write (page step or instant turn jump). Sets exactly the fields
  // onScrolled's GENUINE user-scroll-away branch arms — the deliberate-reader
  // state the existing recoveries already respect — plus the page-write
  // marker that keeps our own tail-landing writes from auto re-engaging.
  // restoredAnchorId tracking deliberately PERSISTS (same as a genuine
  // scroll): the content RO's read-mode corrections keep the viewport stable.
  function establishReadingIntent(fromScrollTop: number) {
    const el = scrollEl;
    if (!el) return;
    if (!isEffectivePageMove(fromScrollTop, el.scrollTop)) return; // no-op action preserves the prior mode
    setFollowing(false);
    setUserScrolledUp(true); // persistent reading intent: the busy-edge self-heal must not yank
    setReadingParked(true);
    parkedAtMsgCount = messages().length;
    contentROArmedLatch = false; // genuine reader action → not eligible for the RO recoveries
    preArmGap = Infinity;
    anchorServoArmed = false; // the reader owns the viewport now
    inputBackedAway = true; // deliberate input-backed episode: settle-glue + turn-finish recovery never yank
    pendingInputAt = Date.now(); // explicit provenance (clicks/keys also stamp via the .chat-main sensors)
    pagingWriteAt = Date.now(); // our write — a tail landing must NOT auto re-engage follow
    pinnedGeom = geom(el); // advance the baseline to the post-write truth (pin()'s idiom)
    setReadingTick((t) => t + 1);
  }

  // One discrete viewport page under the e-ink profile: measure the CURRENT
  // usable height, step by (usable − bounded overlap), clamp to the current
  // extent, write INSTANTLY (never smooth). At the extent the step is a
  // no-op that preserves whatever mode the reader is in (criterion: Next at
  // the tail stays reading / keeps following alike).
  function applyPage(dir: 1 | -1) {
    const el = scrollEl;
    if (!el || !einkProfile()) return; // profile-scoped (controls mount only under ON; double gate)
    const from = el.scrollTop;
    const g: PagingGeometry = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
    const to = dir > 0 ? pageForward(g) : pageBackward(g);
    if (!isEffectivePageMove(from, to)) return;
    el.scrollTop = to; // instant write
    establishReadingIntent(from);
  }

  // Compact semantic turn navigation for NARROW viewports (the desktop dot
  // navigator does not render below the 721px breakpoint): step through the
  // SAME navigator controller's user turns; an effective instant jump
  // establishes reading intent (createNavigator's onInstantJump seam). At
  // the first/last turn the step is a no-op that preserves mode.
  function stepTurn(dir: 1 | -1) {
    const turns = navigator.userTurns();
    if (!turns.length || !einkProfile()) return;
    const active = navigator.activeTurn();
    const cur = active ? Math.max(0, turns.findIndex((t: any) => t.id === active)) : 0;
    const next = cur + dir;
    if (next < 0 || next >= turns.length) return;
    navigator.jumpToMsg(turns[next].id);
  }
  const turnPosition = createMemo(() => {
    const turns = navigator.userTurns();
    if (!turns.length) return "";
    const active = navigator.activeTurn();
    const cur = active ? Math.max(0, turns.findIndex((t: any) => t.id === active)) : 0;
    return `${cur + 1}/${turns.length}`;
  });
  const showTurnNav = createMemo(() => !isDesktop() && navigator.userTurns().length > 1);
  // Static "New below" chip label (null = hidden). Visible ONLY while a
  // deliberate reader is parked off-tail during streaming; the count is the
  // messages that arrived since park (message-boundary granularity). The
  // ticks re-evaluate the GEOMETRY on meaningful arrival (settle lifecycle)
  // and on parked movement — never per streamed token.
  const newBelowLabel = createMemo((): string | null => {
    void arrivalTick();
    void readingTick();
    if (!working() || !readingParked()) return null;
    const el = scrollEl;
    if (!el) return null;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 24) return null; // at/near the tail: nothing below
    const arrived = Math.max(0, messages().length - parkedAtMsgCount);
    return arrived > 1 ? `New below \u00b7 ${arrived}` : "New below";
  });

  // Tail-follow bridge (host tail/follow control): expose the active chat's
  // following state + jumpToLatest to out-of-component consumers (the embed-
  // gated statusEmitter reports `following` in {type:"status"}; the host-driven
  // tailListener dispatches {type:"vh-host-tail",following:true} here). This is
  // the SPA's own "↓ Latest" path — an external force-follow is indistinguish-
  // able from the in-pane pill click. FORCE-UNFOLLOW is deliberately NOT
  // exposed: no native unfollow action exists and an at-bottom following=false
  // is re-engaged by the RO/self-heal recoveries (see tailFollow.ts). App.tsx
  // mounts exactly one ChatView at a time (draft XOR session, in a non-keyed
  // <Show>), so the single late binding is the active instance by construction.
  onCleanup(bindChatTail(following, jumpToLatest));

  // E-ink profile settle-glue (auto-follow on settle): under the profile the
  // tail's layout moves in one-shot lifecycle jumps (the held-back working
  // indication mounting; a held-back block settling into full content — see
  // Part.tsx's settle-lifecycle bridge). The content RO re-pins a viewport
  // that is STILL following; this seam closes the remaining gap for a
  // viewport whose following was dropped WITHOUT reader intent — the same
  // churn frames the existing recoveries service (a keyboard-dismiss clamp /
  // concurrent composer-grow + content-grow frame classified as a scroll-up
  // leaves no physical-input provenance, so nothing else re-engages and a
  // settle taller than TURN_FINISH_RECOVERY_GAP strands the newest content
  // below the fold). Gates mirror the busy→idle recovery's DISCRIMINATION
  // (an input-backed reader — inputBackedAway, armed only by real
  // wheel/pointer/key input — and an active restore contract —
  // restoredAnchorId — are never yanked); the geometric gap gate is
  // deliberately dropped (an unbounded settle is exactly the stranding this
  // seam exists for) and the blocker-card hold suppression added (mirroring
  // the content RO re-pin). The intent latch itself is NOT a gate because
  // every following-drop site arms it, including the system-driven ones this
  // exists to recover. All resets
  // are the established re-engage idiom (see jumpToLatest / the RO
  // recoveries). Profile OFF never reaches here — Part.tsx gates the emit on
  // the profile and this double-checks — so live-path behavior is unchanged.
  const onEinkSettleEvent = () => {
    if (!einkProfile()) return; // profile-scoped (double gate with Part.tsx)
    if (!scrollEl || !ready()) return; // not positioned — maybeRestore owns the viewport
    // E-ink paging (UX Slice 1): a settle-lifecycle event is a MEANINGFUL
    // arrival — refresh the parked reader's "New below" chip BEFORE the
    // follow gates below (a parked reader returns at inputBackedAway, but
    // the arrival still counts for the chip).
    if (readingParked()) setArrivalTick((t) => t + 1);
    if (restoredAnchorId) return; // restore contract owns the viewport (mirror of the busy→idle gate)
    if (inputBackedAway) return; // genuine input-backed reader (mirror of the busy→idle veto)
    if (holdActive()) return; // blocker-card interaction hold (mirror of the content RO re-pin suppression)
    setFollowing(true);
    setUserScrolledUp(false);
    setReadingParked(false); // re-engage ended reading mode
    contentROArmedLatch = false;
    preArmGap = Infinity;
    endAnchorServo(); // re-engage following ⇒ anchor servo state is stale, drop it
    pin(); // INSTANT (a direct scrollTop write — no smooth scrolling anywhere)
  };
  onCleanup(bindEinkSettleListener(onEinkSettleEvent));

  // The Show-live escape (Part.tsx's EinkWorking button) is an app-driven
  // presentation swap (held-back chip → live stream), not reader scroll
  // input. The tap that triggers it stamped `pendingInputAt` (pointerdown
  // over .chat-main covers button taps), and the swap's own layout churn can
  // classify as a user-scroll-away while that stamp is fresh (<300ms) —
  // arming the DURABLE inputBackedAway veto + reading-parked mode, which
  // vetoes every recovery (busy→idle, settle-glue, RO re-pins): the escaped
  // reader strands off-tail with a stuck "↓ Latest" (e2e scroll-follow test
  // 21's CI failure — slow-machine timing; deterministic unit pin in
  // ChatViewEinkEscapeFollow.test.tsx). Clearing the stamp keeps the churn a
  // TRANSIENT drop the settle-lifecycle glue heals (test 23's contract);
  // genuine reader input (wheel — test 22) is untouched, and an
  // already-armed genuine park is NOT released (the reader who wheeled away
  // before tapping keeps their protection). Same idiom as jumpToLatest's
  // `pendingInputAt = 0` for app-driven viewport actions.
  // Timestamp of the last Show-live escape (0 = none). Opens the short window
  // during which onScrolled treats a NO-PROVENANCE scroll-up/down as the
  // escape swap's own layout churn instead of reader intent — see the
  // escape-churn branch in onScrolled for the full mechanism.
  let einkEscapeAt = 0;
  onCleanup(bindEinkEscapeListener(() => {
    pendingInputAt = 0;
    einkEscapeAt = Date.now(); // opens the swap-churn absorption window (onScrolled)
  }));

  // ── Phase-4 load-older (historical page prepend) ─────────────────────────
  // The server (Phase 1-3) ships only a bounded recent tail of a session's
  // transcript; an older page is fetched on demand from
  // GET /vh/session/{id}/messages?before=<oldestResidentID>. The merge happens
  // via insert-if-not-present in `prependMessagesIfAbsent` (reduce.ts); the
  // Contract-B response gate (sesGen/epoch/dirty-retry) lives in `loadOlder`
  // (stream.ts). This view's only responsibilities are: (a) render a Load-
  // older affordance at the top of `.chat-content` when the server says there
  // is older content (`hasOlder`); (b) fire `loadOlder` on click OR on a
  // top-sentinel IntersectionObserver trip (one page per signal — `loadingOlder`
  // prevents chaining); (c) preserve the visible anchor through the prepend by
  // capturing `restoredAnchorId`/`restoredAnchorOffset` BEFORE the fetch so the
  // existing read-mode ResizeObserver branch (line ~940) corrects scrollTop
  // mechanically via `anchorDelta` — NO new scroll code here.
  //
  // `win`/`hasOlder`/`loadingOlder` + `onLoadOlder` are extracted to
  // ./chat/createLoadOlder. The anchor capture below STAYS here — it is
  // scroll-surface-coupled (writes restoredAnchor{Id,Offset} shared with the
  // contentEl RO branch) — and is injected into the controller as `captureAnchor`.
  // The sentinel IO (rooted at scrollEl) + the load-more JSX stay here too.
  function captureAnchorBeforeLoadOlder() {
    if (!scrollEl) return;
    if (following()) return; // tail mode: nothing to preserve
    const cand = bottommostReadFromDom() || messages()[0]?.id;
    if (!cand) return;
    const el = scrollEl.querySelector(`[data-mid="${cssEsc(cand)}"]`) as HTMLElement | null;
    if (!el) return;
    restoredAnchorId = cand;
    restoredAnchorOffset = anchorContentOffset(el);
    // Load-older preserves the reader's CURRENT viewport position (not the
    // restore target) — refresh the servo baseline to this instant.
    restoredAnchorVtop = el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
  }
  const { hasOlder, loadingOlder, onLoadOlder } = createLoadOlder({
    sessionId: () => props.sessionId,
    captureAnchor: captureAnchorBeforeLoadOlder,
  });

  // Scroll restore: reopening a session returns to its read-up-to anchor (the
  // last message scrolled past), else the bottom. `restoredFor` tracks which
  // session we've positioned. The anchor is a monotonic messageID cursor
  // (lib/scroll); `following` stays per-device and is NOT part of the cursor.
  let restoredFor = "";
  // Debounced read-cursor write: computing the bottommost-read message forces a
  // layout sweep (getBoundingClientRect over rows), so it must NOT run per
  // scroll frame. We schedule it on scroll-idle (~400ms quiet) and flush on
  // unmount. localStorage is written at most once per idle period — never per
  // frame (Firefox/WebRender perf: see AGENTS.md "Web frontend performance").
  let readCursorTimer: number | undefined;
  // P1-WEB-004: throttled arm-time stash for the read-cursor switch flush.
  // Extracted to lib/readCursorStash (pure: clock + read producer injected) so
  // the throttle / capture / flush-on-switch state machine is unit-tested. The
  // 400ms debounce + all side effects (setReadAnchor) stay here in the component.
  const readStash = createReadCursorStash();
  function scheduleReadCursor() {
    // P1-WEB-004: throttled arm-time capture so the session-switch flush has the
    // OUTGOING session's last-known read position (leading-edge: first arm fires
    // immediately, making the <400ms switch case deterministic). The pure
    // throttle / capture state lives in lib/readCursorStash; bottommostReadFromDom
    // is the injected read producer (reads-only, one flush), idle during
    // streaming — not the GPU re-raster heat-saga class.
    readStash.arm({
      now: Date.now(),
      draft: !!props.draft,
      hasViewport: !!scrollEl,
      sessionId: props.sessionId,
      read: bottommostReadFromDom,
    });
    clearTimeout(readCursorTimer);
    readCursorTimer = window.setTimeout(() => flushReadCursor(props.sessionId), 400);
  }
  // Compute + persist the current read cursor for `sid` right now. Monotonic:
  // only advances forward (scrolling up to re-read never lowers the stored
  // anchor). At the bottom → caught up → drop the anchor (sparse default).
  function flushReadCursor(sid: string) {
    clearTimeout(readCursorTimer);
    readCursorTimer = undefined;
    if (props.draft || !scrollEl || !sid) return;
    if (nearBottom()) {
      // Restored-reader ownership (O4): while a restored contract is active,
      // a system-driven near-bottom position (the exact-bottom landing /
      // contact-clamp) must NOT clear the persistent anchor via the cursor
      // path — the contract owns the viewport until a GENUINE re-engage (a
      // fresh-input reached-bottom or "↓ Latest"), both of which call
      // endAnchorServo() and clear restoredAnchorId BEFORE this debounce can
      // fire, leaving this guard inert for genuine readers.
      if (!restoredAnchorId) {
        clearReadAnchor(sid);
        readStash.invalidateIfSession(sid);
      }
      return;
    }
    const cand = bottommostReadFromDom();
    if (!cand) return;
    if (orderAhead(cand, getReadAnchor(sid), sm()?.order ?? [])) setReadAnchor(sid, cand);
  }
  // Page-lifecycle flush: the debounced scheduleReadCursor (400ms) can be
  // pending when the OS suspends the page (mobile PWA backgrounded → evicted).
  // pagehide/freeze are the last reliable pre-suspend signals; visibilitychange
  // →hidden is the iOS Safari backstop (iOS does not fire freeze). Cancel the
  // pending debounce and flush SYNCHRONOUSLY + IMMEDIATELY (no new timer) so the
  // last scroll position lands in localStorage before JS is evicted/frozen.
  // Without this, the last scroll within 400ms of suspension was never persisted
  // → reopen returned to a stale anchor. props.sessionId is reactive, so reading
  // it in the handler yields the CURRENT session (ChatView is reused across
  // sessions; the effect at the session-switch re-points props.sessionId).
  const flushReadCursorOnSuspend = () => {
    clearTimeout(readCursorTimer);
    flushReadCursor(props.sessionId);
  };
  const onVisHideFlush = () => {
    if (document.visibilityState === "hidden") flushReadCursorOnSuspend();
  };
  window.addEventListener("pagehide", flushReadCursorOnSuspend);
  document.addEventListener("freeze", flushReadCursorOnSuspend);
  document.addEventListener("visibilitychange", onVisHideFlush);
  onCleanup(() => {
    window.removeEventListener("pagehide", flushReadCursorOnSuspend);
    document.removeEventListener("freeze", flushReadCursorOnSuspend);
    document.removeEventListener("visibilitychange", onVisHideFlush);
  });
  // Read-through cursor from live geometry: the bottommost message whose top has
  // scrolled to/past the container top. Stops measuring at the first row below
  // the top (rows are in order), so it's ~O(rows above the fold) per sweep.
  function bottommostReadFromDom(): string | undefined {
    if (!scrollEl) return undefined;
    const cTop = scrollEl.getBoundingClientRect().top;
    const rows: { id: string; top: number }[] = [];
    for (const m of messages()) {
      const el = scrollEl.querySelector(`[data-mid="${cssEsc(m.id)}"]`) as HTMLElement | null;
      if (!el) continue; // unmounted (lazy) — can't measure; skip
      const top = el.getBoundingClientRect().top - cTop;
      rows.push({ id: m.id, top });
      if (top > 0) break; // first row below the top ends the sweep
    }
    return bottommostReadWithFallback(rows);
  }
  // Is `cand` ahead of (or equal-and-newer than) the stored anchor in message
  // order? Drives the monotonic guard. A missing/stale stored anchor is treated
  // as behind, so the first write always lands. Extracted as the pure
  // `orderAhead` helper in lib/scroll (the `order` array is threaded explicitly
  // at the call site above so the helper has no closure captures and is unit-
  // tested in tests/unit/scroll.test.ts).
  function maybeRestore() {
    if (restoredFor === props.sessionId || !scrollEl) return false;
    const anchor = props.draft ? undefined : getReadAnchor(props.sessionId);
    if (anchor) {
      // Defer until the session's message snapshot has arrived (order non-empty).
      // On a fresh page reload, the rAF fallback / an early RO can fire before
      // the network delivers messages — without this guard the anchor row
      // wouldn't exist yet, we'd fall to the bottom, mark restoredFor, and lose
      // the anchor for good. Returning false (without setting restoredFor) lets
      // the next RO (fired when messages land and contentEl grows) retry the
      // restore. NOTE: keyed off order LENGTH, not object truthiness — openSession
      // (sync/actions.ts) pre-initializes the message slot to a truthy-but-empty
      // {order:[],byId:{}} the instant a session is selected, so sm() is truthy
      // BEFORE the real snapshot arrives; an empty order means "not delivered yet".
      //
      // delivered() gate (pre-select-hydration race fix): if messagesDelivered has
      // already flipped true while the order is STILL empty, there is nothing
      // left to wait for — either the session is genuinely empty (the stale-
      // anchor branch below pins to bottom + setReady, revealing the empty
      // state), messagesDelivered flipped via messages.loaded AFTER the batch
      // staged (pendingBatch coordination in stream.ts serializes that flip
      // behind the batch decode), or — the third shape — a live
      // message.upsert flipped it while the history batch was still IN FLIGHT
      // (439b166: the reducer cannot distinguish a cold session with pending
      // history from a genuinely-empty one at upsert time). In the third shape
      // the defers below are bypassed with history merely pending: the
      // stale-anchor branch pins to bottom and sets restoredFor, and the
      // third-shape anchor re-arm effect below ("Third-shape anchor re-arm")
      // clears that lockout and re-runs this restore when the batch lands the
      // anchor row. Without this gate the empty-order defer returned false
      // FOREVER for a stored anchor → ready() never set → revealed() false →
      // the pre-selected session stayed blank until a manual switch-away+back.
      if (!sm()?.order?.length && !delivered() && !messageFailed()) return false;
      // Defer until the seeded ANCHOR specifically has arrived — not just any
      // message. The length guard above only blocks the empty-order window. Lazy
      // hydration then streams a PARTIAL snapshot: the store's
      // reconcileMessagesLocked emits one message.upsert per message in a loop,
      // so order grows one id at a time BEFORE messages.loaded flips delivered()
      // (~:254). An RO can fire when order=["m1"] (length truthy → guard passes)
      // but the seeded anchor (e.g. m4) isn't in it yet. Restoring then would
      // miss the anchor, fall into the stale-anchor pin below, and — restoredFor
      // already set — lock out every later retry, yanking the reader to the live
      // tail and losing their read position. Defer (return false, no restoredFor)
      // until EITHER the anchor lands in order OR delivery completes.
      //
      // The !delivered() gate is what keeps a GENUINELY-stale anchor (post
      // full-delivery the id is simply absent — deleted/truncated history) from
      // wedging the view: once delivered() is true (and per-message upserts are
      // all processed before messages.loaded, the anchor is guaranteed in order
      // if it exists at all) we stop deferring and fall through to the pin
      // below. restoredFor is set only AFTER this check so a no-op deferral
      // never locks out retries.
      const order = sm()?.order ?? [];
      if (!order.includes(anchor) && !delivered() && !messageFailed()) return false;
      restoredFor = props.sessionId;
      // Position the anchor at the top of the viewport (instant — no smooth
      // flash on restore). The message ROW ([data-mid]) always exists in the
      // DOM; only its heavy parts are lazy-mounted (Deferred), so this works
      // even for a mid-conversation anchor — the parts mount as they near the
      // viewport right after, and browser scroll-anchoring (overflow-anchor:
      // auto) absorbs the off-screen height changes as deferred content fills in.
      const el = scrollEl.querySelector(`[data-mid="${cssEsc(anchor)}"]`) as HTMLElement | null;
      if (el && order.includes(anchor)) {
        setFollowing(false);
        // Restored to a mid-history anchor = genuine read intent (we land away
        // from the bottom). Arm the latch like the scroll-away arm (~:812) so
        // the busy-edge self-heal effect (~:390, edge && !userScrolledUp()) does
        // NOT yank the reader off this anchor to the tail on reopen of a busy
        // session. The stale/no-anchor branches below arm false because they
        // land AT the bottom (system restore = follow intent reset).
        setUserScrolledUp(true);
        // E-ink paging (UX Slice 1): a mid-history restore is also PARKED
        // reading — the "New below" regime applies during streaming.
        setReadingParked(true);
        parkedAtMsgCount = messages().length;
        // Reset any system-arm recovery state armed BEFORE the restore (the
        // contentEl RO's user-scroll-up misclassification can arm
        // contentROArmedLatch + a small preArmGap during the pre-restore
        // hydration window, while the baseline still sits at the mount-pin
        // bottom). Without this reset, the scrollEl RO's contentROArmedLatch
        // recovery (which has no restoredAnchorId gate) fires on the first
        // post-restore viewport-churn frame, yanks the freshly-restored reader
        // to the tail, and the resulting reached-bottom classification CLEARS
        // the anchor — the restored-reader flake (scroll-follow test 12 under
        // repeat-each stress). A restored reader is read-mode: the system-arm
        // recovery must not apply to them.
        contentROArmedLatch = false;
        preArmGap = Infinity;
        const delta = el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
        // delta is viewport px under UI zoom (CSS `zoom` on :root; see
        // lib/zoom) while scrollTop is zoomed-layout px — convert once so the
        // anchor lands exactly at the viewport top at any zoom (the raw delta
        // overshoots by the zoom factor above 100%, undershoots below).
        scrollEl.scrollTop += layoutPx(delta);
        // Record the logical anchor + baseline geometry so the content RO can
        // measure anchorDelta on later hydration/load-more and correct a
        // frozen viewport mechanically (overflow-anchor:auto is assist-only).
        restoredAnchorId = anchor;
        restoredAnchorOffset = anchorContentOffset(el);
        pinnedGeom = geom(scrollEl);
        // Arm the restore-contract servo at the exact instant of positioning:
        // the measured post-write vtop (incl. any clamp error) is the target
        // every trusted correction holds until the reader's first input.
        anchorServoArmed = true;
        restoredAnchorVtop = el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
      } else {
        // Stale anchor (message since deleted) — fall back to the bottom.
        setFollowing(true);
        setUserScrolledUp(false); // system restore to bottom — not user intent
        setReadingParked(false); // ...and not reading mode
        pin();
      }
    } else {
      restoredFor = props.sessionId;
      setFollowing(true);
      setUserScrolledUp(false); // opened at the bottom — not user intent
      setReadingParked(false); // ...and not reading mode
      pin();
      // Pinned to the bottom on open — no scroll event fires for a programmatic
      // position, so onScrolled/ackSession never runs (and even a synthetic
      // scroll from pin() is skipped by the self-pin sentinel in onScrolled).
      // Ack explicitly so the finished-unread dot clears immediately when a
      // finished session is opened already at the bottom. The anchor branch
      // above deliberately does NOT ack here — but since the tab-pairs slice,
      // SELECTION itself acks (actions.setSelectedId → ackSession), so an
      // unread root is already server-cleared by the time either branch runs;
      // this force call remains for the fresh-load race (selection restored
      // from URL/localStorage goes through setSelectedIdRaw, before Stream-1
      // arms the FE unread flag — see ackSession's force doc).
      if (!props.draft) ackSession(props.sessionId, { force: true });
    }
    setReady(true); // positioned — safe to reveal
    return true;
  }
  // When the (reused) view switches sessions, arm a restore for the new one and
  // hide it until that restore positions it. The leaving session's read cursor is
  // written on scroll-idle by the debounced observer; we cancel any pending
  // debounce here because measuring geometry now would record the WRONG session —
  // by the time this effect runs the memo/DOM have already flipped to the entering
  // session.
  //
  // P1-WEB-004 — the <400ms switch gap is closed via an arm-time stash.
  // scheduleReadCursor captures (sid, bottommostReadFromDom) on a throttled
  // leading edge (≤5/sec) as the user scrolls, so the OUTGOING session's
  // last-known read position survives even when the 400ms debounce is still
  // pending at switch time. The effect body below flushes that stash (monotonic
  // guard against the OUTGOING session's order, NOT sm()?.order — that's already
  // the entering session here) BEFORE clearing the pending debounce. Measuring per
  // scroll FRAME was NOT an option — the throttled leading edge is a CPU
  // layout-read (reads-only, one flush) at ≤5/sec, idle during streaming,
  // categorically distinct from the per-frame GPU re-raster heat saga
  // (AGENTS.md "Web frontend performance").
  //
  // The stash is invalidated at every anchor-clear site (flushReadCursor
  // nearBottom branch + onScrolled atBottom branch): a scroll-up →
  // return-to-bottom → switch sequence must NOT re-apply a stale mid-history
  // anchor on switch.
  createEffect(
    on(
      () => props.sessionId,
      (id, prevId) => {
        // P1-WEB-004: flush the arm-time stash for the OUTGOING session before the
        // debounce is cancelled. Monotonic guard against the outgoing session's order
        // (NOT sm()?.order — that's the entering session at this point).
        // P1-WEB-004: flush the arm-time stash for the OUTGOING session before the
        // debounce is cancelled. Monotonic guard against the outgoing session's order
        // (NOT sm()?.order — that's the entering session at this point). The peek
        // guard defers the anchor/order reads to the matching-stash path, matching
        // the inlined original (both reads are pure; on() untracks this body too).
        const stashed = readStash.peek();
        if (prevId && stashed && stashed.sid === prevId) {
          const order = state.messages[prevId]?.order ?? [];
          const decision = readStash.flushForOutgoing(prevId, getReadAnchor(prevId), order);
          if (decision.write && decision.cand) setReadAnchor(prevId, decision.cand);
        }
        readStash.consume(); // consumed; entering session re-arms on its own scroll
        if (prevId) clearTimeout(readCursorTimer);
        // Reset the geometry baseline: it's stale from the leaving session, and
        // an anchor restore doesn't pin to refresh it — so without this reset the
        // content RO delta could be measured against a stale-large value when the
        // user later reaches a shorter session's bottom. {-1,-1,-1} is the "no
        // valid snapshot yet" sentinel, so the first real pin after switch
        // proceeds normally.
        pinnedGeom = { scrollTop: -1, scrollHeight: -1, clientHeight: -1 };
        endAnchorServo();
        restoredFor = "";
        // Reset the recovery/latch state too: a spurious arm in the LEAVING
        // session (contentROArmedLatch/preArmGap) must not carry into the
        // entering session's scrollEl RO recovery branch (which has no
        // restoredAnchorId guard and would yank a mid-history reader).
        // prevWorkingEnd is reset so a busy→idle edge crossing sessions (busy A
        // → idle B) does not fire the busy→idle recovery on B's ready() flip.
        contentROArmedLatch = false;
        preArmGap = Infinity;
        prevWorkingEnd = false;
        // Approach A: the leaving session's input-backed veto must not carry
        // into the entering session (would wrongly suppress a legitimate
        // recovery, or yank if polarity were ever inverted).
        pendingInputAt = 0;
        inputBackedAway = false;
        // E-ink paging (UX Slice 1): same cross-session reset for the reading
        // mode marker + the page-write marker (a stale marker could suppress
        // the entering session's reached-bottom re-engage for one write).
        setReadingParked(false);
        pagingWriteAt = 0;
        parkedAtMsgCount = 0;
        // Same cross-session hygiene for the escape-churn window: a stale
        // einkEscapeAt from the leaving session would mis-absorb the entering
        // session's first no-provenance scroll as the swap's own churn (a
        // wrong re-pin at the tail). The window is escape-scoped, and the
        // entering session has had no escape.
        einkEscapeAt = 0;
        // Same cross-session hygiene for the P4 content-RO stamps: a stale
        // contentResizeAt from the leaving session would vouch for the entering
        // session's first scroll as that change's churn (a wrong absorption at
        // the tail; pinned in ChatViewScrollResize P4-A10). The window is
        // content-scoped, and the entering session has had no content change.
        contentResizeAt = 0;
        contentShrinkAt = 0;
        setReady(false);
        // Fallback reveal: if no content change fires the ResizeObserver (so
        // maybeRestore never runs), position + reveal on the next frame anyway.
        requestAnimationFrame(() => {
          if (!ready()) maybeRestore();
        });
        void id;
      },
    ),
  );
  // P1-WEB reveal-gate self-heal (O1 collapsed-frontier): the cold-stub load
  // delivers a session in TWO SSE frames — messages.batch grows the DOM (a
  // content ResizeObserver fires maybeRestore, but if the user's stored read
  // anchor isn't in the partial order yet, maybeRestore defers at ~:792 WITHOUT
  // setting ready), then messages.loaded flips delivered()=true but adds NO DOM
  // → the ResizeObserver does NOT re-fire → maybeRestore never runs again →
  // ready stays false → revealed() false → the transcript is stuck at
  // opacity:0 forever (switch-away+back worked because on the 2nd visit the
  // messages were resident AND delivered, so the ~:792 defer was bypassed). This
  // effect re-runs maybeRestore precisely when delivered()/messageFailed()
  // flip: with delivered() now true the ~:792 defer condition is false, so
  // maybeRestore proceeds and sets ready. Safe + idempotent: maybeRestore
  // early-returns once restoredFor===sid (set exactly when ready flips true), so
  // this is a no-op once the view is restored. `on(...)` limits re-runs to the
  // delivered/messageFailed signals only — NOT to the many reads inside
  // maybeRestore (order, geometry) — so this can't hot-loop on streaming.
  createEffect(
    on(
      () => delivered() || messageFailed(),
      () => {
        if (!ready()) maybeRestore();
      },
    ),
  );
  // Third-shape anchor re-arm (439b166 follow-up): a cold session WITH
  // server-side history can receive a live `message.upsert` BEFORE the history
  // `messages.batch` arrives on the wire (server-side the cold batch is
  // published outside the session lock, so live deltas can win the race). The
  // reducer's first-live-message flip then fires with history merely in
  // flight — at upsert time that shape is indistinguishable from a genuinely
  // empty session, so the flip is deliberate (see projectMessageEvent's
  // three-shapes comment). With delivered()=true and the stored anchor still
  // absent from the one-message order, maybeRestore above bypasses both
  // defers, falls to the stale-anchor pin-to-bottom, sets restoredFor, and
  // locks out every retry — so when the batch lands moments later the
  // reader's stored anchor is silently dropped (read position lost). This
  // effect heals exactly that: on the false→true transition of "the stored
  // anchor row is present in this session's resident order", clear the
  // restoredFor lockout and re-run maybeRestore, which now takes the
  // genuine-anchor branch and repositions the reader. Guards: restoredFor
  // must be THIS session (the early-flip lockout exists), restoredAnchorId
  // empty (a genuine restore or a load-older capture owns the viewport —
  // never yank it), ready() with a scrollEl, and following() with
  // !userScrolledUp() (a reader who scrolled during the early-reveal window
  // chose a position — respect it; the anchor stays stashed for the next
  // open). `on(...)` keys off the anchor-presence boolean only — NOT the
  // many reads inside the guards — so this can't hot-loop on streaming, and
  // the prev===false check means the mount run (prev undefined) never fires.
  createEffect(
    on(
      () => {
        const anchor = props.draft ? undefined : getReadAnchor(props.sessionId);
        return !!anchor && !!sm()?.order?.includes(anchor);
      },
      (present, prev) => {
        if (prev !== false || !present) return;
        if (restoredFor !== props.sessionId) return;
        if (restoredAnchorId !== undefined) return;
        if (!ready() || !scrollEl) return;
        if (!(following() && !userScrolledUp())) return;
        restoredFor = "";
        maybeRestore();
      },
    ),
  );
  // P1-WEB reveal-gate latch arming: whenever the BASE reveal condition
  // (positioned + delivered/failed) becomes true for THIS session — via ANY
  // maybeRestore entry path (ResizeObserver, the rAF fallback, or the
  // delivered-flip self-heal above) — record the session id in the latch so a
  // later transient delivered() drop can't re-strand the shown transcript. Reads
  // only reactive signals (no DOM), so it re-runs exactly on those flips.
  createEffect(() => {
    if (ready() && (delivered() || messageFailed())) setRevealedOnce(props.sessionId);
  });
  createEffect(() => {
    const hidden = !props.draft && !revealed();
    if (!hidden) {
      setShowLoading(false);
      return;
    }
    const t = window.setTimeout(() => setShowLoading(true), 150);
    onCleanup(() => clearTimeout(t));
  });
  // Reactive ack: covers "session finished WHILE the user was already glued to
  // the bottom watching it". The server sends an unread.set event → the dot
  // appears — but no scroll event fires (the viewport didn't move), so
  // onScrolled/ackSession never runs and the dot sticks until a manual scroll.
  // This effect acks when unread is set AND we're following AND at the bottom.
  // Reactivity keys off unread/following/ready (signals), NOT off nearBottom()
  // (a live DOM geometry read) — so it re-runs only when those signals change,
  // never per scroll frame. The unread gate keys off the ROOT id (rootOf), not
  // the raw session id: state.unread is keyed by root server-side, so a
  // subsession viewer glued to its bottom also sees its root's dot clear
  // (matching onScrolled's ackSession, which resolves to root internally — the
  // ackSession call below still takes the raw id for the same reason). Loop-
  // safety: ackSession clears the very signal this effect tracks
  // (setState("unread", root, undefined)) and early-returns when
  // !state.unread[root], so it can't re-trigger. (attendingNow() only governs
  // notification markRead, not the unread clear.)
  createEffect(() => {
    // Re-evaluate when the RO re-pins to the bottom (repinTick) — see decl. The
    // signal reads below are what make this effect reactive; repinTick closes
    // the gap where nearBottom() is a non-reactive DOM read.
    repinTick();
    if (props.draft || !ready() || !following()) return;
    if (!state.unread[rootOf(props.sessionId)]) return;
    if (!nearBottom()) return;
    ackSession(props.sessionId);
  });
  // Re-pin through every height change (new message, streaming tokens, and the
  // raw→rendered-HTML swap) — but only while following. Restore first if pending.
  onMount(() => {
    if (!contentEl) return;
    // The navigator highlight is an O(turns) getBoundingClientRect sweep; running
    // it on every streamed height change is wasteful. Debounce it so it recomputes
    // once content settles. `pin()` stays per-fire (cheap) so following stays glued
    // — a trailing debounce there would stop auto-scroll during a continuous stream.
    let navDebounce: number | undefined;
    const ro = new ResizeObserver(() => {
      if (maybeRestore()) return;
      if (!scrollEl) return;
      const current = geom(scrollEl);
      // P4: record what THIS frame did to the content size, before any branch
      // below advances the baseline — onScrolled's layout evidence (see the
      // decl). {-1,-1,-1} sentinel (pre-first-pin) records nothing.
      if (pinnedGeom.scrollHeight >= 0 && current.scrollHeight !== pinnedGeom.scrollHeight) {
        contentResizeAt = Date.now();
        if (current.scrollHeight < pinnedGeom.scrollHeight) contentShrinkAt = Date.now();
      }
      // Single scroll-action gate per cycle: tail-follow XOR read-anchor, never
      // both. following() picks the axis; maybeRestore already returned above if
      // it owned this cycle. The dual-axis reducer decomposes content-delta +
      // viewport-delta + clamp and treats genuine user scroll-intent as the
      // RESIDUAL — replacing the single-axis `scrollTop < pinnedTop && !shrank`
      // guard that deadlocked on simultaneous content-grow + viewport-shrink
      // (typing during a live stream / composer grow).
      if (following()) {
        const d = classifyScrollDelta({ previous: pinnedGeom, current, mode: "tail", following: true });
        if (d.intent === "user-scroll-up") {
          // Input provenance (Approach A — the rule the read-mode servo below
          // already applies): a layout frame is not a scroll event. A genuine
          // gesture reaches onScrolled first, carrying fresh input, and owns
          // the drop there. Without fresh input an up-residual on this frame
          // is scroll-anchoring churn: content shrinking ABOVE the browser's
          // anchor node while the tail grows moves scrollTop UP by the shrink
          // with the newest content still on screen — indistinguishable from a
          // scroll-up for the reducer (its churn guards cover viewport delta
          // and DOWN content-insert only). Dropping there mounted ↓ Latest at
          // a ≤ nearBottom() gap for a reader who never scrolled. Re-glue
          // instead: following is still true here, so no parked or restored
          // reader can enter this branch.
          const freshInput = pendingInputAt !== 0 && Date.now() - pendingInputAt < INPUT_FRESHNESS_MS;
          if (freshInput) {
            // Fresh wheel/pointer/key since the last pin: keep round-0
            // semantics — treat the residual as a genuine scroll-away (after
            // content+viewport+clamp accounted). Let it win; do NOT pin.
            setFollowing(false);
            setUserScrolledUp(true);
            contentROArmedLatch = true; // system-driven arm → eligible for the recovery branch below
            // Capture the PRE-arm gap (pinnedGeom still holds the previous frame's
            // geometry here — the common tail advances it only after this branch).
            preArmGap =
              pinnedGeom.scrollHeight >= 0
                ? pinnedGeom.scrollHeight - pinnedGeom.scrollTop - pinnedGeom.clientHeight
                : Infinity;
          } else if (!holdActive() && current.scrollHeight >= 0) {
            // No-input churn while following: stay glued to the tail (same
            // holdActive suppression as the re-glue below; epsilon-guarded so
            // a no-op frame writes nothing).
            const target = Math.max(0, current.scrollHeight - current.clientHeight);
            if (Math.abs(current.scrollTop - target) > 1) scrollEl.scrollTop = target;
          }
        } else if (d.shouldScroll && d.newScrollTop !== undefined && !holdActive()) {
          // Layout churn (grow/shrink/viewport resize) while still following:
          // re-glue to the bottom. Epsilon-guarded inside the reducer against
          // no-op churn. SUPPRESSED while the operator is interacting with the
          // PendingInput blocker (holdActive) — see the signal's declaration
          // for the safety invariant. The classifier still runs (above) so
          // intent/gates advance normally; only this one write is skipped.
          scrollEl.scrollTop = d.newScrollTop;
        }
        // Nudge the reactive ack to re-check nearBottom() now that geometry
        // settled (closes the late-arm window described at repinTick's decl).
        setRepinTick((t) => t + 1);
      } else if (restoredAnchorId) {
        // Read mode: preserve the logical anchor through grow/shrink ABOVE the
        // viewport that overflow-anchor:auto failed to track (hydration,
        // load-more, reasoning-block fill-in). Measure the anchor's content-
        // coordinate shift and route it through the reducer; a frozen viewport
        // is corrected mechanically instead of mistaken for user intent.
        const ael = scrollEl.querySelector(`[data-mid="${cssEsc(restoredAnchorId)}"]`) as HTMLElement | null;
        if (ael) {
          const off = anchorContentOffset(ael);
          const anchorDelta = restoredAnchorOffset >= 0 ? off - restoredAnchorOffset : 0;
          // Input provenance (Approach A infra): this frame carries no fresh
          // wheel/pointer/key input over the viewport region ⇒ any same-frame
          // scrollTop movement is browser/system scroll-anchoring, so the
          // reducer may also correct PARTIAL tracking (browser moved by less
          // than anchorDelta — its anchor node sits below our logical row and
          // under-tracks above-anchor shrink during Deferred hydration).
          // Without this, the un-corrected remainder persists after heights
          // settle (no further RO frames) and the restored reader sits ~a row
          // off the anchor permanently (the read-position e2e flake, −103px).
          // A reader with fresh input keeps the strict gate — never yanked
          // (wheel in either direction, pointer incl. drag, scroll-nav keys).
          const freshInput = pendingInputAt !== 0 && Date.now() - pendingInputAt < INPUT_FRESHNESS_MS;
          const d = classifyScrollDelta({
            previous: pinnedGeom,
            current,
            mode: "read",
            following: false,
            anchorDelta,
            trustedNoUserInput: !freshInput,
          });
          if (d.shouldScroll && d.newScrollTop !== undefined) {
            scrollEl.scrollTop = d.newScrollTop;
          }
          // Armed restore-contract servo: while no user input has arrived
          // since positioning, hold the anchor ABSOLUTELY at the
          // restore-captured vtop — the incremental write above can only
          // preserve the offset it inherited, so any institutionalized drift
          // (browser partial tracking captured at a baselining instant) is
          // snapped out here instead of defended.
          if (anchorServoArmed && !freshInput) {
            const vt = ael.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
            if (Math.abs(vt - restoredAnchorVtop) > 1) {
              scrollEl.scrollTop += layoutPx(vt - restoredAnchorVtop);
            }
          }
          restoredAnchorOffset = off; // advance measured baseline
          // Keep the servo baseline current so the next trusted scroll event
          // measures drift from this cycle's settled truth (NaN-safe: an
          // untracked anchor just records).
          restoredAnchorVtop = ael.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
        }
      } else if (contentROArmedLatch) {
        // (b) non-recovery fix: a concurrent content-grow + viewport-shrink frame
        // can spuriously arm the intent latch above (the dual-axis reducer's
        // viewport-churn guard admits most concurrent frames, but a frame where
        // content-delta dominates the residual slips through as user-scroll-up).
        // Once armed, the following() branch above stops re-pinning, so the next
        // streamed chunk grows scrollHeight while scrollTop stays frozen → the
        // viewport drifts off the tail and nothing recovers: the scrollEl RO
        // only observes clientHeight changes; onScrolled only scroll events;
        // the self-heal/visibility effects are gated on !userScrolledUp(). This
        // branch recovers a SYSTEM-driven arm on the next content grow when the
        // reader was still at the tail — mirrors the scrollEl RO recovery below
        // but for the content-grow axis. The gap gate uses preArmGap (captured at
        // the arm site, BEFORE the common tail advanced pinnedGeom to this frame's
        // large post-arm gap) to reject a mid-history reader; contentROArmedLatch
        // rejects a genuine user-scroll arm (cleared at onScrolled).
        if (preArmGap < RECOVERY_TAIL_GAP) {
          setFollowing(true);
          setUserScrolledUp(false);
          setReadingParked(false); // re-engage ended reading mode
          contentROArmedLatch = false;
          preArmGap = Infinity;
          inputBackedAway = false; // Approach A: re-engage clears the veto
          pendingInputAt = 0;
          endAnchorServo(); // re-engage following ⇒ anchor servo state is stale, drop it
          pin();
        }
      }
      // Advance the geometry baseline to the settled state (after any write +
      // browser clamp) so the next RO computes an incremental delta.
      pinnedGeom = geom(scrollEl);
      clearTimeout(navDebounce);
      navDebounce = window.setTimeout(navigator.scheduleActiveTurn, 150);
    });
    ro.observe(contentEl);
    onCleanup(() => {
      ro.disconnect();
      clearTimeout(navDebounce);
      // Flush the current session's read cursor before the reused view unmounts
      // (e.g. navigating to settings). At unmount the DOM still reflects this
      // session, so the geometry sweep is valid here (unlike on session switch).
      clearTimeout(readCursorTimer);
      if (scrollEl && !props.draft) flushReadCursor(props.sessionId);
    });
  });

  // Track the scroll-area height to size the navigator window (how many ticks fit).
  onMount(() => {
    navigator.measureNavCap();
    if (!scrollEl) return;
    const ro = new ResizeObserver(() => {
      navigator.measureNavCap();
      // Viewport resized (window resize, mobile keyboard toggle, composer
      // grow/shrink, layout shift). When following, re-glue to the bottom: a
      // viewport SHRINK leaves scrollTop ~unchanged while the bottom edge moves
      // DOWN, so without this re-pin we'd sit "Live" but not at the tail. Gated
      // on ready() so initial scroll-restore (maybeRestore) owns positioning.
      //
      // When NOT following, re-engage ONLY for the genuine "stuck on ↓ Latest"
      // recovery: a pure clientHeight GROW (composer shrink / keyboard dismiss)
      // fires this RO but NO scroll event, so onScrolled can't recover it — the
      // RO must re-engage `following` when the grow lands a near-tail reader back
      // at the bottom. Two gates, BOTH required:
      //   (1) NOW at the bottom — nearBottom()'s 24px standard (the SAME
      //       definition onScrolled's reached-bottom re-glue and the jump pill
      //       use). NOT classifyScrollDelta's 1px atBottom: a composer-shrink
      //       recovery lands ~10px from the bottom — "at the bottom" by the
      //       user-facing 24px line, yet outside the reducer's strict 1px, so the
      //       reducer classifies it intent="none" and would skip it (bug-2b).
      //   (2) WAS near the tail pre-resize — the baseline (pinnedGeom) gap is
      //       within RECOVERY_TAIL_GAP. onScrolled advances pinnedGeom to the
      //       settled geometry on EVERY scroll, so a deliberate ~30px one-line
      //       scroll-up that dropped following leaves a ~30px baseline gap; this
      //       gate must be WIDER than nearBottom's 24px to admit that nudge.
      //
      // bug-2b vs P1-WEB-042 tension: bug-2b (scroll up ~30px, then composer
      // shrink lands at the bottom) MUST recover; P1-WEB-042 (a mid-history
      // reader ~300px up whose viewport merely GREW to overlap the bottom) must
      // NOT be yanked. The distinguishing signal is the pre-resize gap MAGNITUDE
      // (near-tail vs mid-history), NOT the grow size: both can carry a large
      // clientHeight grow, so a grow-magnitude or grow-explains-gap test cannot
      // separate them (a 320px grow closes both a 10px and a 300px gap). Only
      // the absolute baseline gap can — hence gate (2) is a gap threshold. See
      // RECOVERY_TAIL_GAP for the value rationale. contentDelta is structurally
      // ~0 here (the container's own height change moves clientHeight, not
      // scrollHeight — content changes fire the contentEl RO instead).
      if (!scrollEl || !ready()) return;
      if (following()) {
        pin();
      } else if (anchorServoArmed) {
        // Restore-contract gate: while the maybeRestore anchor servo owns the
        // viewport (armed at the anchor positioning, disarmed at the reader's
        // first genuine scroll / any re-engage), the system recoveries below
        // must NOT fire. The restored reader can legitimately land INSIDE the
        // recoveries' admission bands on unsettled hydration layout — the
        // anchor delta is measured before below-anchor rows finish hydrating,
        // so a mid-history anchor can sit ~17px off the content bottom, inside
        // nearBottom's 24px band AND under RECOVERY_TAIL_GAP — and bug-2b would
        // "recover" them to the tail, killing the restore contract (the
        // scroll-follow test-12 reopen flake: pin → reached-bottom → anchor
        // cleared). The contentEl RO's read-mode branch owns repositioning for
        // a restored reader; these recoveries serve readers whose off-tail
        // position is theirs, not the restore's. anchorServoArmed (not
        // restoredAnchorId) is the discriminator: it is cleared at onScrolled's
        // genuine user-scroll arm, so a restored reader who then deliberately
        // scrolls near the tail keeps bug-2b's composer-shrink recovery.
        return;
      } else {
        // (b) non-recovery fix: a spurious arm (the contentEl RO's concurrent
        // content-grow + composer-grow race) can leave the reader near the tail
        // but with a viewport-explained gap. If content then STOPS streaming (the :1178 case — the stream finishes mid-race), the contentEl
        // RO never fires another frame to run its recovery branch above; only this
        // scrollEl RO observes the ongoing composer-grow. Recover here when the
        // PRE-arm gap was at the tail (preArmGap, captured before the common tail
        // advanced pinnedGeom). contentROArmedLatch is cleared by a genuine user
        // scroll, so this never yanks a real reader.
        if (contentROArmedLatch && preArmGap < RECOVERY_TAIL_GAP) {
          setFollowing(true);
          setUserScrolledUp(false);
          setReadingParked(false); // re-engage ended reading mode
          contentROArmedLatch = false;
          preArmGap = Infinity;
          inputBackedAway = false; // Approach A: re-engage clears the veto
          pendingInputAt = 0;
          endAnchorServo(); // re-engage following ⇒ anchor servo state is stale, drop it
          pin();
          return;
        }
        // bug-2b recovery: a composer SHRINK (clientHeight grow) lands a near-tail
        // reader back at the bottom with no scroll event. Two gates, BOTH required:
        //   (2) WAS near the tail pre-resize — the baseline (pinnedGeom) gap is
        //       within RECOVERY_TAIL_GAP. onScrolled advances pinnedGeom on EVERY
        //       scroll, so a deliberate ~30px scroll-up leaves a ~30px baseline
        //       gap (admitted); a mid-history ~300px reader is rejected. See
        //       RECOVERY_TAIL_GAP for the value rationale.
        //   (1) NOW at the bottom — nearBottom()'s 24px standard (NOT the reducer's
        //       strict 1px atBottom: a composer-shrink recovery lands ~10px from
        //       the bottom — outside the reducer's 1px, so it would skip (bug-2b)).
        const prev = pinnedGeom;
        // {-1,-1,-1} sentinel (pre-first-pin) → never recover.
        const prevGap =
          prev.scrollHeight >= 0
            ? prev.scrollHeight - prev.scrollTop - prev.clientHeight
            : Infinity;
        if (prevGap >= RECOVERY_TAIL_GAP) return; // (2) mid-history reader — never yank
        if (!nearBottom()) return; // (1)
        setFollowing(true);
        setUserScrolledUp(false);
        setReadingParked(false); // re-engage ended reading mode
        contentROArmedLatch = false;
        preArmGap = Infinity;
        inputBackedAway = false; // Approach A: re-engage clears the veto
        pendingInputAt = 0;
        endAnchorServo(); // re-engage following ⇒ anchor servo state is stale, drop it
        pin();
      }
    });
    ro.observe(scrollEl);
    onCleanup(() => ro.disconnect());
  });

  // Approach A — physical-input provenance listeners. Stamp `pendingInputAt`
  // on real input over the chat viewport REGION so onScrolled's user-scroll-
  // away branch can arm `inputBackedAway`, the contentEl RO's read-mode
  // correction can pick the strict gate, and the drift servo can hand the
  // viewport to the reader. These are OUTSIDE the geometry classifier, so the
  // :1178 race (which fires NO real input — it is composer autosize + a
  // streamed chunk) cannot fake provenance. Four surfaces on .chat-main cover
  // every deliberate-reader modality:
  //   • wheel        — wheel/trackpad in BOTH directions (the deterministic
  //     e2e paths: wheel-up no-yank AND post-restore wheel-down continue-
  //     reading). Stamping down used to be skipped to keep a coincident :1178
  //     up-misclassification from falsely arming the veto, but the drift servo
  //     ALSO reads this marker and an unstamped wheel-down made every
  //     post-restore down-tick "trusted" drift — the servo reverted the
  //     reader's own scrolling tick-by-tick. The residual veto exposure (a
  //     real wheel within 300ms of a :1178 misclassification falsely arming
  //     it) is bounded by INPUT_FRESHNESS_MS + the geometric gate, and costs
  //     at most one skipped re-glue (recoverable via "↓ Latest").
  //   • pointerdown  — mouse/touch/pen AND scrollbar-thumb drag. Scoped to
  //     .chat-main (the scroll viewport + its overlays), NOT .chat-scroll: the
  //     turn navigator's dots render OUTSIDE the scroll container, and a nav
  //     jump is user input too — without this scoping the drift servo treated
  //     the jump's smooth-scroll frames as untrusted drift, reverted them,
  //     and each corrective scrollTop write also CANCELED the smooth
  //     animation (the jump died at its first frame).
  //   • pointermove  — with a button held (e.buttons !== 0): restamps through
  //     a continuous drag so the many scroll events of ONE gesture keep their
  //     provenance (hover moves stamp nothing). Together with dropping the
  //     end-of-onScrolled consume-clear, a drag no longer loses provenance
  //     after its first scroll event.
  //   • keydown      — scroll-nav/activation keys (SCROLL_NAV_KEYS), bubbling
  //     from the tabindex=0 elements the transcript CONTAINS (ToolPart panes,
  //     .msg-perf) and from the navigator/Latest buttons. Keyboard scrolling
  //     is a real modality, not a moot one.
  // passive where it matters: observation only — never preventDefault — and a
  // passive wheel listener avoids WebRender scroll-jank on the always-present
  // scroll surface (AGENTS.md "Web frontend performance"). The composer is
  // OUTSIDE .chat-main, so typing and composer drags never stamp. ChatView is
  // reused across sessions and chatMainEl is stable across the reuse, so a
  // single onMount mount/unmount pair covers the component's lifetime.
  onMount(() => {
    if (!chatMainEl) return;
    const onWheel = () => {
      pendingInputAt = Date.now();
    };
    const onPointerDown = () => {
      pendingInputAt = Date.now();
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.buttons !== 0) pendingInputAt = Date.now();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (SCROLL_NAV_KEYS.has(e.key)) pendingInputAt = Date.now();
    };
    const node = chatMainEl;
    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointermove", onPointerMove);
    node.addEventListener("keydown", onKeyDown);
    onCleanup(() => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("keydown", onKeyDown);
    });
  });

  // Scroll handling: track follow state, advance the read cursor (debounced),
  // and mark the session read (ack) when its bottom is reached.
  function onScrolled() {
    if (!scrollEl) return;
    if (!ready()) return;
    // E-ink paging (UX Slice 1): while parked, refresh the chip's geometry
    // evaluation on every scroll event (the off-tail check is a plain DOM
    // read; this tick is what makes it reactive). OFF/parked-false: no-op.
    if (readingParked()) setReadingTick((t) => t + 1);
    const current = geom(scrollEl);
    // Own-pin bail (perf guard): a scroll event whose offset matches our last
    // programmatic pin is our own write, not user input — skip the per-frame
    // nearBottom/ack/navigator work. NOTE the && following(): this KEEPS
    // following true (just returns), which is the composer-grow deadlock fix —
    // the old code fell through and flipped following false because nearBottom()
    // was stale after the viewport moved. Tolerate ≤1px sub-pixel drift.
    if (following() && Math.abs(current.scrollTop - pinnedGeom.scrollTop) <= 1) return;
    // Classify the transition through the dual-axis reducer: content-delta +
    // viewport-delta + clamp are accounted for, and genuine user scroll-intent
    // is the RESIDUAL. This replaces the single-axis `shrank` guard that
    // mis-fired on simultaneous viewport-shrink + content-grow.
    const d = classifyScrollDelta({
      previous: pinnedGeom,
      current,
      mode: following() ? "tail" : "read",
      following: following(),
    });
    // E-ink escape churn absorption (round 2 of the e2e scroll-follow test-21
    // CI failure): the Show-live escape swaps the held-back chip for the live
    // engine, and on a contended machine the chip-unmount SHRINK (browser
    // clamps scrollTop down to the smaller range) and the first live-flush
    // REGROW land inside the SAME rendering update — so the compound scroll
    // event reports a net contentDelta ≈ 0 with scrollTop sitting the clamp
    // below the (barely-moved) expected value, i.e. an UP residual that
    // neither churn guard in classifyScrollDelta absorbs (viewport-guard needs
    // a viewport delta; the insert-guard is DOWN-only + grow-only). Classified
    // user-scroll-up with NO input provenance, this frame used to drop
    // following AND clear contentROArmedLatch — the one dead-end state: the
    // escaped live stream then grew below the fold for the WHOLE turn (the
    // content-RO re-pin only runs while following; the recovery branches are
    // latch/anchor-gated) until the settle-glue re-engaged at turn end.
    // Within the short window after the escape, a no-provenance scroll-up is
    // the swap's own churn — re-engage + re-pin (the onEinkSettleEvent idiom)
    // instead of dropping. Gates keep every genuine-reader protection intact:
    // fresh physical input in the window keeps the REAL drop path (provenance
    // gate — a wheel after tapping Show live still parks the reader), an
    // already-armed inputBackedAway park is never released (veto gate — the
    // reader who wheeled away before escaping keeps their park), and the
    // window only opens on an actual escape (profile-gated seam: OFF never
    // emits, and this double-checks the profile).
    const escapeFreshInput =
      pendingInputAt !== 0 && Date.now() - pendingInputAt < INPUT_FRESHNESS_MS;
    // Same veto set as onEinkSettleEvent, minus the not-positioned check
    // (onScrolled runs on the live element): restore contract owns the
    // viewport, genuine input-backed park keeps its protection, a
    // blocker-card hold suppresses re-engagement, fresh physical input keeps
    // the REAL drop path.
    const escapeChurn =
      einkProfile() &&
      !inputBackedAway &&
      !restoredAnchorId &&
      !holdActive() &&
      !escapeFreshInput &&
      einkEscapeAt !== 0 &&
      Date.now() - einkEscapeAt < EINK_ESCAPE_CHURN_MS;
    // Rule A (P4 / S2b) layout evidence: the contentEl RO observed a content
    // size change within CONTENT_CHURN_MS (see the contentResizeAt decl).
    const roObservedChurn = contentResizeAt !== 0 && Date.now() - contentResizeAt < CONTENT_CHURN_MS;
    if (escapeChurn && (d.intent === "user-scroll-up" || d.intent === "user-scroll-down")) {
      setFollowing(true);
      setUserScrolledUp(false);
      setReadingParked(false); // the churn never ended following in intent
      contentROArmedLatch = false;
      preArmGap = Infinity;
      endAnchorServo(); // re-engage following ⇒ anchor servo state is stale, drop it
      pin(); // INSTANT re-glue (direct scrollTop write)
    } else if (
      // Rule A (P4 / S2b) — the scroll-event twin of the content-RO rule F1.
      // While following, a scroll-up with NO fresh wheel/pointer/key input that
      // a layout frame evidences, INSIDE the tail band, is that frame's
      // scroll-anchoring churn, not a reader gesture: content shrinking ABOVE
      // the browser's anchor node while the tail grows moves scrollTop UP with
      // the newest content still on screen, and the reducer's churn guards
      // cover viewport delta and DOWN inserts only. Dropping mounted ↓ Latest
      // inside the 24px tail band for a reader who never scrolled. Two kinds of
      // evidence, one arm:
      //   (a) the event's own content shrink (d.contentDelta < 0): the scroll
      //       event was observed BEFORE the observer (S2 traces: stream frames
      //       arrive `scroll +24 → ro +26`), so the baseline still shows this
      //       frame's net shrink. A GROW is deliberately NOT evidence
      //       (ChatViewEinkEscapeFollow's no-escape pin keeps its drop).
      //   (b) a content size change the observer saw within CONTENT_CHURN_MS,
      //       ONE-SHOT (the stamp is consumed): the net-zero frame fires no
      //       observer of its own, so only the adjacent stream frame vouches —
      //       weak, timing-based evidence, hence confined to the single scroll
      //       event an anchoring adjustment dispatches (a stale-input touch
      //       drag's next event carries no new evidence and still drops).
      // The band (nearBottom) is part of the claim for BOTH kinds, not a
      // convenience: inside it the newest content is still on screen, so the
      // re-glue undoes at most the band's width of nobody's scroll. A scroll-up
      // that LEAVES the band keeps today's drop even when a content change
      // coincides — during a stream a size change near any given event is the
      // common case, so it cannot vouch for a viewport that moved away from the
      // tail (find-in-page, hash, focus, a navigator jump, or the programmatic
      // scroll-away scroll-follow.spec's "mid-stream scroll up" performs: with
      // (a) unbounded it was absorbed and yanked 1101px back to the tail).
      // Everything else keeps the drop below: fresh input (a real gesture
      // reaches this handler carrying it), and any scroll-up with no layout
      // evidence (focus, find-in-page, hash, a programmatic scroll).
      // following() is part of the condition: a parked or restored reader never
      // enters.
      following() &&
      d.intent === "user-scroll-up" &&
      !(pendingInputAt !== 0 && Date.now() - pendingInputAt < INPUT_FRESHNESS_MS) &&
      nearBottom() &&
      (d.contentDelta < 0 || roObservedChurn)
    ) {
      if (roObservedChurn) contentResizeAt = 0; // one-shot: an observed change explains ONE scroll event
      // Stay glued (the F1 churn idiom): re-glue to the new tail, epsilon-guarded
      // so a no-op frame writes nothing, and suppressed under a blocker-card
      // hold exactly like the RO re-pin. No latch, no park: nothing was intent.
      if (!holdActive()) {
        const target = Math.max(0, current.scrollHeight - current.clientHeight);
        if (Math.abs(current.scrollTop - target) > 1) scrollEl.scrollTop = target;
      }
    } else if (d.intent === "reached-bottom") {
      // Restored-reader ownership (O4, the landing-contract fix): while a
      // restored contract is active (restoredAnchorId set), SYSTEM-driven
      // geometric bottom contact must NOT transfer the reader to
      // tail-follow. The captured defect: an unsettled-layout restore (or a
      // system content-shrink clamp) lands the reader at the exact content
      // bottom with zero reader input, and this branch then flipped
      // following, ended the anchor servo, and cleared the stored anchor —
      // silently destroying the restore contract (e2e: REACHED_BOTTOM
      // t:74/102 with no input; TURNFIN gap:0 afterwards). The
      // discriminator is Approach-A input provenance: a GENUINE reader
      // scroll back to the bottom carries fresh physical input
      // (pendingInputAt within INPUT_FRESHNESS_MS) and keeps the full
      // re-engage path — ownership protection must not swallow legitimate
      // re-engage. System frames (restore landings, content-shrink clamps,
      // browser scroll-anchoring) fabricate no input and cannot arm it.
      const freshInput = pendingInputAt !== 0 && Date.now() - pendingInputAt < INPUT_FRESHNESS_MS;
      // E-ink paging (UX Slice 1): OUR OWN page/turn write landing at the
      // tail must NOT re-engage follow — "Next reaching the tail remains
      // reading". The marker is fresh only within the same input window as
      // the write, so a GENUINE reader scroll back to the bottom (which
      // carries no fresh page write) keeps the full re-engage path below.
      const pagingWriteFresh = pagingWriteAt !== 0 && Date.now() - pagingWriteAt < INPUT_FRESHNESS_MS;
      if (readingParked() && pagingWriteFresh) {
        // Preserve reading mode: no following flip, no servo end, no anchor
        // clear, no read ack. The baseline advance + drift code below still
        // runs (the geometric truth is recorded).
      } else if (restoredAnchorId && !freshInput) {
        // Preserve the contract: no following flip, no servo end, no anchor
        // clear, no read ack. The baseline advance + drift-servo code below
        // still runs (the geometric truth is recorded); the read-mode RO
        // correction keeps holding the anchor through later churn.
      } else if (
        // Rule B (P4 / S2b): an INPUT-backed park meeting the browser's CLAMP.
        // The reader parked by real input (inputBackedAway, armed above); a run
        // collapsing until everything fits then shrinks the scroll range under
        // them and the browser clamps the viewport to the bottom. That is
        // layout, not their scroll-back, so it must not silently convert the
        // park into tail-follow (the next turn would stream under their
        // hands). The discriminator is READER MOVEMENT, not input freshness:
        // a genuine scroll back down carries a residual beyond epsilon, while a
        // clamp leaves the position exactly where content + range account for
        // it (|residual| <= 1). Freshness cannot do the job here — the collapse
        // tap that causes this very clamp is itself fresh input (pointerdown on
        // .chat-main), and a native touch pan stops delivering pointer events
        // once the browser takes the gesture, so a touch fling back to the
        // bottom arrives with stale input and must still re-engage. The
        // residual alone is not enough either (a decelerating fling's last step
        // can sit inside epsilon), so a content SHRINK must evidence the frame:
        // this event's own (observed before the observer) or one the observer
        // saw within CONTENT_CHURN_MS (observed after it — the real-page order:
        // the collapse's RO runs first and advances the baseline). Scoped to
        // content shrinks on purpose: a viewport-grow clamp is bug-2b's
        // recovery shape and keeps re-engaging here like its RO twin.
        inputBackedAway &&
        Math.abs(d.residualUserDelta) <= 1 &&
        (d.contentDelta < 0 || (contentShrinkAt !== 0 && Date.now() - contentShrinkAt < CONTENT_CHURN_MS))
      ) {
        // Preserve the park: no following flip, latch/park markers untouched
        // (the "↓ Latest" pill stays as the resume control), no read ack. The
        // baseline advance below still runs (the geometric truth is recorded).
        // The reader's ways out are unchanged: their own scroll back down
        // (residual → the re-engage arm), or the pill (jumpToLatest).
      } else {
        // Re-engage following (scroll-back-to-bottom, or a clamp over a park
        // that is not input-backed). Clear the intent latch + ack unread.
        setFollowing(true);
        setUserScrolledUp(false);
        setReadingParked(false); // back at the tail by genuine intent — reading mode ended
        inputBackedAway = false; // Approach A: re-engage clears the input veto
        endAnchorServo(); // bottom re-glue = restore contract AND anchor state ended
        if (!props.draft) {
          clearReadAnchor(props.sessionId);
          readStash.invalidateIfSession(props.sessionId);
          ackSession(props.sessionId);
        }
      }
    } else if (d.intent === "user-scroll-up" || d.intent === "user-scroll-down") {
      // Genuine scroll-away from the tail (residual outside epsilon). Drop
      // following + arm the latch so the busy-edge self-heal does NOT yank the
      // reader. Schedule a debounced read-cursor write.
      setFollowing(false);
      setUserScrolledUp(true);
      contentROArmedLatch = false; // genuine user scroll → NOT eligible for contentEl RO recovery
      preArmGap = Infinity;
      anchorServoArmed = false; // the reader owns the viewport now
      // Approach A: if this scroll-away was backed by fresh physical input (a
      // real wheel/pointer/key within INPUT_FRESHNESS_MS), arm the durable veto so the
      // busy→idle turn-finish recovery does NOT yank a deliberate reader. The
      // :1178 race has no physical input → pendingInputAt is stale/0 → the veto
      // stays unset → geometric recovery remains intact. (The marker is NOT
      // consume-cleared here — see INPUT_FRESHNESS_MS: the 300ms expiry is its
      // only bound, so continuous gestures keep their provenance.)
      if (pendingInputAt && Date.now() - pendingInputAt < INPUT_FRESHNESS_MS) {
        inputBackedAway = true;
        // E-ink paging (UX Slice 1): an input-backed scroll-away is ALSO
        // parked reading (deliberate history position) — arm the marker so
        // the "New below" regime applies to a wheel/touch reader too.
        setReadingParked(true);
        parkedAtMsgCount = messages().length;
      }
      if (!props.draft) scheduleReadCursor();
    } else {
      // intent === "none": layout churn (content/viewport resize fully
      // accounted for, residual within epsilon). Do NOT flip following — that
      // flip was the deadlock root. While following, the tail branch already
      // targeted the bottom; apply it so a viewport shrink re-glues. While not
      // following, preserve position (schedule a cursor read).
      if (following() && d.shouldScroll && d.newScrollTop !== undefined) {
        scrollEl.scrollTop = d.newScrollTop;
      } else if (!props.draft) {
        scheduleReadCursor();
      }
    }
    // Advance the baseline to the settled geometry (after any write) so the
    // next scroll/RO event computes an incremental delta.
    pinnedGeom = geom(scrollEl);
    // Read-mode anchor alignment (baseline pair + trusted drift servo).
    //
    // The contentEl RO's anchor correction derives anchorDelta against
    // (pinnedGeom, restoredAnchorOffset). A scroll event between two RO
    // cycles advances pinnedGeom HERE — if restoredAnchorOffset lags at its
    // last-RO value, the next RO adds the FULL inter-RO anchor shift on top
    // of the already-moved st baseline and overshoots by exactly the
    // browser's partial move (observed +40px during Deferred hydration).
    // Re-baseline the anchor offset at the SAME instant so both sides of the
    // delta refer to one moment.
    //
    // The servo: the browser's scroll-anchoring can PARTIALLY track an
    // above-anchor shift (its anchor node sits below our logical row), and
    // once this scroll event re-baselines, that partial-tracking error is
    // invisible to every later RO (anchorDelta ≈ 0) — the restored reader
    // sits tens of px off the anchor permanently. When the event carries NO
    // fresh physical input (wheel/pointer/key — Approach A provenance), the
    // scrollTop movement was browser/system anchoring, so the measured drift
    // of the anchor's viewport-top vs its last accepted value is corrected
    // here. A user-backed event NEVER corrects — it re-baselines (accepts
    // the reader's chosen position). NaN sentinel = untracked: first event
    // after restore/load-older baselines without correcting.
    //
    // "Trusted" is TWO-TIER (provenance review fix):
    //   • armed era (anchorServoArmed, i.e. NO user input since restore):
    //     provenance only. The classify result is NOT consulted because this
    //     handler's classify call cannot pass anchorDelta — a browser
    //     partial-tracking shift of >1px arrives here classified as
    //     user-scroll, and gating on it would kill the exact corrections the
    //     armed era exists to make (the observed −103px/+40px residuals). In
    //     this era there is no user input by definition, so untrusted =
    //     fresh physical input = the reader taking ownership.
    //   • post-disarm era (the reader has input at least once): provenance
    //     AND the classify result — never correct a frame classified as
    //     user-scroll-up/down. This is the belt for modalities the sensors
    //     might still miss and for programmatic scrolls that carry no sensor
    //     at all: a navigator-dot jump, a wheel-down, a keyboard scroll all
    //     classify as user intent (large residual, no anchor shift modeled
    //     here) and must NEVER be reverted — pre-fix, an unstamped wheel-down
    //     or a nav jump was reverted tick-by-tick (and the corrective write
    //     also canceled the browser's smooth-scroll animation).
    if (restoredAnchorId && !following()) {
      const ael = scrollEl.querySelector(`[data-mid="${cssEsc(restoredAnchorId)}"]`) as HTMLElement | null;
      if (ael) {
        const vtop = ael.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
        const freshInput = pendingInputAt !== 0 && Date.now() - pendingInputAt < INPUT_FRESHNESS_MS;
        const userIntent = d.intent === "user-scroll-up" || d.intent === "user-scroll-down";
        const trusted = !freshInput && (anchorServoArmed || !userIntent);
        // First fresh physical input since restore: the reader has taken
        // ownership of the viewport — disarm the absolute restore servo
        // permanently (the incremental regime below never yanks them).
        if (!trusted) anchorServoArmed = false;
        if (trusted && !Number.isNaN(restoredAnchorVtop) && Math.abs(vtop - restoredAnchorVtop) > 1) {
          scrollEl.scrollTop += layoutPx(vtop - restoredAnchorVtop);
          pinnedGeom = geom(scrollEl);
        }
        restoredAnchorOffset = anchorContentOffset(ael);
        const settled = ael.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
        restoredAnchorVtop = settled;
      }
    }
    // Approach A: the marker's only lifecycle bound is the INPUT_FRESHNESS_MS
    // expiry (see its decl) — deliberately NO consume-clear here, so the
    // scroll events of a continuous gesture (drag / touch pan / smooth
    // scrollIntoView) all keep the provenance of the gesture's initiating
    // input.
    navigator.scheduleActiveTurn();
  }

  const [focusMode, setFocusMode] = createSignal(false);
  // Browser back exits composer focus mode (and consumes its history entry).
  bindBackDismiss(focusMode, () => setFocusMode(false), "focusmode");

  // Auto-grow the composer up to a cap, then scroll; keep the highlight mirror
  // scrolled in lockstep.
  let taRef: HTMLTextAreaElement | undefined;
  // --- prompt-history recall (C5) ------------------------------------------
  // Extracted to createPromptHistory (a SolidJS `create...` controller factory,
  // mirroring createComposerAutocomplete / createQueueDrainer). The factory owns
  // the walk state machine (histMode/histIdx/histDraft), the Up/Ctrl+Up/Down
  // keyboard handler, and resetHistory — the single reset seam every
  // invalidation site calls (autocomplete onApplied, onInput, paste, inline
  // attach, session switch, send). The shared onKeyDown dispatcher (ac.onAcKeyDown
  // FIRST → send → hist.onHistoryKey LAST, preserving the autocomplete → send →
  // history precedence) moved to the Composer component (./chat/Composer.tsx)
  // with the rest of the composer JSX.
  const hist = createPromptHistory({
    input,
    setInput,
    textarea: () => taRef,
    sessionId: () => props.sessionId,
  });
  let mirrorRef: HTMLDivElement | undefined;
  // Command-palette "Focus composer" action.
  const onFocusComposer = () => taRef?.focus();
  onMount(() => window.addEventListener("vh:focus-composer", onFocusComposer));
  onCleanup(() => window.removeEventListener("vh:focus-composer", onFocusComposer));

  // Phase-4 load-older IntersectionObserver: when the top sentinel scrolls
  // within `rootMargin` of the viewport AND there's no page in flight, fire
  // `onLoadOlder()`. The `loadingOlder()` signal is the single-flight guard
  // (mirrors `pageInFlight` in stream.ts) so one page lands per intersection
  // signal — no auto-chaining. The sentinel is observed via a ref callback
  // (refs fire before onMount) so a remount when `hasOlder` flips back to true
  // after eviction re-observes correctly.
  onMount(() => {
    if (!scrollEl) return;
    loadMoreObserver = new IntersectionObserver(
      (entries) => {
        if (loadingOlder()) return;
        if (entries.some((e) => e.isIntersecting)) void onLoadOlder();
      },
      { root: scrollEl, rootMargin: "600px 0px 0px 0px" }
    );
    if (topSentinelEl) loadMoreObserver.observe(topSentinelEl);
  });
  onCleanup(() => {
    loadMoreObserver?.disconnect();
    loadMoreObserver = undefined;
    topSentinelEl = undefined;
  });

  // --- composer autocomplete (@file / @agent / /command) ---------------------
  // Extracted to createComposerAutocomplete (a SolidJS `create...` controller
  // factory, mirroring createQueueDrainer). The factory owns the suggestion
  // state machine (caret-driven activeToken detection + agent filter + async
  // command/file fetch with a stale-request guard), keyboard navigation, and
  // applyAc. The presentational popover JSX + acStyle() positioning (reads the
  // composer rect) + the shared onKeyDown dispatcher moved to the Composer
  // component (./chat/Composer.tsx): ac.onAcKeyDown FIRST → send →
  // hist.onHistoryKey LAST (C5 hooks the prompt-history controller into that
  // dispatcher).
  //
  // onApplied is the C5 seam: it calls hist.resetHistory() (the prompt-history
  // controller's reset) whenever an item is applied, so an in-flight history
  // walk doesn't leak a recalled value onto a freshly-spliced token.
  const ac = createComposerAutocomplete({
    input,
    setInput,
    agents,
    textarea: () => taRef,
    sessionId: () => props.sessionId,
    draft: () => !!props.draft,
    onApplied: () => hist.resetHistory(),
  });
  // --- attachments (C6) -----------------------------------------------------
  // Extracted to createAttachments (a SolidJS `create...` controller factory,
  // mirroring createComposerAutocomplete / createPromptHistory /
  // createComposerPaste / createQueueSync). The factory owns the attachment
  // signals (attachments/uploading), the inline-mode token<->File<->text Map
  // (inlineFiles), the presentInlineIds orphan-truth memo, and the pipeline
  // (addFiles/remove/reinsert/flush/upload). This view keeps ONLY the
  // attachment-chip JSX (<For>, orphan accessor reads via presentInlineIds),
  // the send() flow's own orchestration (resolveInlineAttachments +
  // ownership-snapshot clear, which reads attachments()/setAttachments/
  // inlineFiles RETURNED here), and buildParts.
  //
  // syncCaret is the C3 seam (caret sync after an inline markdown-ref insert so
  // autocomplete token detection tracks the new caret). onInlineInsert is the C5
  // seam (reset prompt-history walk cursors: the inline insert bypasses the
  // textarea onInput that would reset history naturally). inlineActive is
  // precomputed here as effectiveInline(modelHasVision(curModel()),
  // inlineAttachForced()) so the factory owns NO model/vision/pref concern.
  const inlineActive = () => effectiveInline(modelHasVision(curModel()), inlineAttachForced());
  const att = createAttachments({
    input,
    setInput,
    textarea: () => taRef,
    sessionId: () => props.sessionId,
    draft: () => !!props.draft,
    fileInput: () => fileInputRef,
    inlineActive,
    syncCaret: () => ac.syncCaret(),
    onInlineInsert: () => hist.resetHistory(),
  });
  // --- composer paste/clipboard (C4) ---------------------------------------
  // Extracted to createComposerPaste (a SolidJS `create...` controller factory,
  // mirroring createComposerAutocomplete / createPromptHistory). The factory
  // owns the textarea onPaste (harvest pasted files/images → addFiles), the
  // paste button's async Clipboard-API read (pasteFromClipboard: insert-at-
  // caret vs replace-all), and the paste button's tap-vs-hold classification
  // (classifyHold from lib/copyHold). This view keeps ONLY the addFiles
  // IMPLEMENTATION (attachment rendering + geometry) + the presentational
  // button JSX: the factory returns the event handlers wired into that JSX.
  //
  // syncCaret is the C3 seam (caret sync after a clipboard-API text insert so
  // autocomplete token detection tracks the new caret). onTextInsert is the C5
  // seam (reset prompt-history walk cursors: the button bypasses the textarea,
  // so the natural onInput that would reset history never fires).
  const paste = createComposerPaste({
    input,
    setInput,
    textarea: () => taRef,
    syncCaret: () => ac.syncCaret(),
    addFiles: (files) => void att.addFiles(files),
    onTextInsert: () => hist.resetHistory(),
  });

  // --- queue recovery (retract-to-compose + mark-sent) ---------------------
  // Extracted to createQueueRecovery (a SolidJS `create...` controller factory,
  // mirroring createAttachments / createComposerAutocomplete / createPromptHistory
  // / createComposerPaste) so the recovery state machine (occupied-composer
  // guard → confirm-delete-first → restore text → filter attachments → reset
  // transient state → best-effort focus, plus the mark-sent resolve) is unit-
  // testable in isolation. This view keeps ONLY the wiring: it passes its own
  // signals/closures + the existing reset seams (ac.dismissAc, hist.resetHistory)
  // + the observable removeQueued (Slice 1) and the existing resolveQueued. The
  // recovery actions are exposed to QueueChip at the queue render site below.
  // INVARIANTS: retract NEVER enqueues/repends (it deletes + restores text; the
  // subsequent Send enqueues a NEW item). markSent NEVER enqueues/dispatches —
  // it only resolves an `unknown` item to terminal `sent`. dispatching stays
  // non-removable (retract confirms the DELETE before touching the composer).
  const recovery = createQueueRecovery({
    sessionId: () => props.sessionId,
    input,
    setInput,
    attachments: att.attachments,
    setAttachments: (next) => att.setAttachments(next),
    dismissAutocomplete: () => ac.dismissAc(),
    resetHistory: () => hist.resetHistory(),
    textarea: () => taRef,
    removeQueued,
    resolveQueued,
    notify: (n) => pushNotification({ ...n, sessionID: props.sessionId }),
  });

  const MAX_COMPOSER_PX = 200;
  function autosize() {
    const ta = taRef;
    if (!ta) return;
    // Capture the bottom-anchor state BEFORE resizing: growing/shrinking the
    // composer changes .chat-scroll's clientHeight (they share the flex column),
    // and the async scrollEl ResizeObserver that normally re-glues the tail can
    // land a frame late (visible jump) or be skipped when following()==false yet
    // the user is still near the bottom — leaving scrollTop fixed and tucking the
    // tail UNDER the composer. Pinning here, synchronously in the same frame as
    // the keystroke, keeps distFromBottom≈0 (latest content stays visible, no
    // transient) in BOTH idle and working states. `nearBottom()` is read against
    // the PRE-resize geometry so a grow that pushes distFromBottom past the
    // re-engage threshold is still corrected. ready() gates session-switch
    // scroll-restore (maybeRestore owns positioning during the switch→ready
    // window). The scrollEl RO re-confirms after layout (idempotent) and owns
    // non-typing resizes (window resize, mobile keyboard toggle).
    const stick = !!scrollEl && ready() && (following() || nearBottom());
    if (focusMode()) {
      ta.style.height = "100%";
    } else {
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, MAX_COMPOSER_PX) + "px";
    }
    if (mirrorRef) mirrorRef.scrollTop = ta.scrollTop;
    // Re-pin so the tail stays visible. pin() (not a raw scrollTop write) so the
    // geometry baseline pinnedGeom advances in lockstep — otherwise the scroll
    // event from this pin fails onScrolled's own-pin bail (|Δ|>1 once streaming
    // content has grown the tail since the last baseline) and following is
    // mis-classified away. Cheap: one layout per keystroke, not per scroll frame.
    if (stick) pin();
  }
  // Re-measure after any value change (typing, draft restore, send-clear).
  // requestAnimationFrame (not queueMicrotask): autosize reads ta.scrollHeight,
  // which is layout-derived. On a session switch-back the draft-restore
  // setInput() fires this effect, but a microtask ran BEFORE the browser's
  // style-recalc/layout phase of the frame, so scrollHeight was stale (the
  // PREVIOUS session's content) and the composer collapsed toward rows=1 until
  // the next keystroke re-measured. rAF defers the measure past the layout
  // flush, so scrollHeight reflects the restored content. (jsdom has no layout
  // engine; covered by a faithful stale-scrollHeight contract test.)
  createEffect(() => {
    input();
    focusMode();
    requestAnimationFrame(autosize);
  });

  // Focus-mode toggle re-glue (test 110 / focus-toggle flake): toggling focus
  // resizes the composer dramatically (textarea → height:100%), firing scroll
  // events whose browser-anchor shift can spuriously drop following at the tail
  // before autosize's pin runs — leaving the reader "stuck on ↓ Latest" once the
  // turn finishes, with no recovery (the gap left by the resize exceeds the RO
  // recovery's nearBottom band). Preserve tail-following across the resize:
  // capture following() in the SAME reactive tick as the toggle (a signal read,
  // so NO layout reflow — the value is the PRE-toggle state, before any resize
  // scroll event has fired), then restore + re-pin after the layout settles
  // (rAF). Gated on wasFollowing so a reader who scrolled up is NOT yanked
  // (P1-WEB-042; test 5 toggles focus while scrolled-up and expects the Latest
  // button to stay suppressed). Complements the classifyScrollDelta viewport-
  // churn guard in lib/scroll.ts, which handles the common case but cannot cover
  // every anchor-shift magnitude under a large composer resize.
  createEffect(
    on(
      () => focusMode(),
      (_v, prev) => {
        if (prev === undefined || !scrollEl || !ready()) return;
        const wasFollowing = following();
        requestAnimationFrame(() => {
          if (!wasFollowing || !scrollEl || !ready()) return;
          setFollowing(true);
          setUserScrolledUp(false);
          setReadingParked(false); // re-engage ended reading mode
          pin();
        });
      },
    ),
  );

  // Reset to bottom + restore this session's saved draft when switching sessions.
  createEffect(
    on(
      () => props.sessionId,
      () => {
        setFollowing(true);
        setUserScrolledUp(false); // entering a session = fresh follow intent
        // Defense-in-depth (commit-review tier1_b/F1): PendingInput now releases
        // its hold on unmount, but if a prior session's card unmounted mid-
        // interaction AND its cleanup ran inside the session-switch transition,
        // a stale holdActive could survive. Reset it here alongside the other
        // transient scroll-state resets so a fresh session always starts unheld.
        setHoldActive(false);
        // Reset prompt-history walk cursors on session switch so an Up/Ctrl+Up
        // walk started in the previous session doesn't leak its index/mode into
        // the new session's recall.
        hist.resetHistory();
        setInput(loadVersioned<string>(draftKey(props.sessionId || "__new__"), 1, "", (o) => (typeof o === "string" ? o : "")));
        // Pin to bottom on the next frame — but only if we're still following.
        // This races the chat-scroll session-switch restore (maybeRestore): if the
        // restored session had a stored mid-history anchor, maybeRestore's anchor
        // branch runs between this effect and the rAF and sets following=false
        // (positioning the viewport at the anchor). An unconditional pin() here
        // would then yank the reader off the anchor to the live tail and clear the
        // seed. Guard on following() — every other pin() caller (self-heal, resume,
        // both ROs) already gates on it; this was the lone unguarded caller. When
        // maybeRestore restored an anchor (following=false) the pin is skipped; when
        // it pinned to bottom itself (no-anchor/stale branch) or hasn't run yet,
        // following stays true and the backstop pin proceeds unchanged.
        requestAnimationFrame(() => {
          if (following()) pin();
        });
      },
    ),
  );
  // Persist the draft per session as the buffer changes.
  //
  // WHY this effect keys off input() ONLY (via on(input, ...)) and NOT
  // props.sessionId: the draft-restore effect above reloads the target
  // session's draft into input() on a session switch. If THIS save effect
  // also depended on props.sessionId, a bare session-switch would re-run it
  // with the STALE buffer (the previous session's text, before the restore
  // effect's setInput has taken effect for the new id) under the NEW key —
  // clobbering the target session's persisted draft with the previous
  // session's text. On a rapid switch sequence (A->B->A->B, or any browser
  // timing that interleaves restore-across-sid-changes with save) this
  // corrupts both slots so neither session's draft restores. Keying off
  // input() alone means save only fires when the buffer ACTUALLY changes,
  // by which point restore has already set it to the current session's
  // draft — so every write lands under the correct, current key. (Regression
  // test: web/tests/unit/ChatViewDraftPerSession.test.tsx.)
  createEffect(on(input, (v) => {
    const sid = props.sessionId || "__new__";
    if (v) saveVersioned(draftKey(sid), 1, v);
    else localStorage.removeItem(draftKey(sid));
  }));

  // In draft mode, materialize the server session on first send; otherwise use
  // the current session id. Send-reliability slice 2: the draft path consumes
  // createSession's CERTAINTY — an outcome-unknown failure (timeout / proxy
  // 502: the session MAY exist) marks the in-flight send attempt (ownerKey
  // "draft", minted by createSend before the single-flight) uncertain so
  // send()'s notification tells the operator to CHECK before re-sending (a
  // re-send may create a second session; createSession has no idempotency
  // key — a known unmet follow-up). A definitive failure returns plain null
  // and send() records rejected/restore.
  //
  // A1 create-linkage (send-defers study): the unknown branch also hands the
  // POST-armed timestamp (r.startedAt) to markOwnerSessionCreateUnknown so the
  // record carries the create-attempt window — SendStatus's draft-view
  // affordance correlates it with a session whose time.created lands inside
  // the window (operator-confirmed; never auto-re-keyed).
  async function ensureSession(): Promise<string | null> {
    if (props.draft) {
      // Capture the draft owner key at ENTRY — the create await below can
      // run 12s+, and the uncertain mark must land under the project the
      // operator SENT from, not whichever project is current at resolution.
      const draftKey = draftOwnerKey(projectDir());
      const r = await createSessionWithCertainty();
      if (r.id) return r.id;
      if (r.certainty === "unknown") {
        markOwnerSessionCreateUnknown(draftKey, r.detail || "session create outcome unknown", r.startedAt);
      }
      return null;
    }
    return props.sessionId;
  }

  // A1 create-linkage confirm — the navigation half of the affordance's click
  // (SendStatus does the record re-key via transferOwnerSendAttempts BEFORE
  // calling this; the re-key never happens without the operator's click).
  // DUPLICATES SessionTree.openSessionChat (setSelectedId + setView("chat"))
  // deliberately WITHOUT importing it: openSessionChat additionally closes
  // the narrow-tier nav drawer, which is moot here — the affordance button
  // lives in the composer, so the chat is already the revealed view when
  // this can be hit (importing would add drawer-close behavior we don't
  // want from the composer).
  function openLinkedSession(id: string) {
    setSelectedId(id);
    setView("chat");
  }

  // C8: the send/dispatch cluster (buildParts, captureConfig, sendText,
  // dispatchQueuedItem, dispatchSend, runShell, send) is extracted to
  // ./chat/createSend so it can be exercised in isolation. The factory owns NO
  // session/composer/queue/transport state — it is all injected as deps here.
  // retry() (in createMessageActions below) calls resendText; the drainer below
  // forwards to dispatchQueuedItem (config capture moved inside that method,
  // matching queueDrain.ts's `dispatch` signature). undo/redo are injected as
  // lazy closures: createSend needs them, but they live in createMessageActions
  // which needs resendText FROM createSend — a cycle. Both deps are consumed
  // lazily (undo/redo at send-time for "/undo" "/redo"; resendText at retry-
  // click-time), so a forward declaration bridges it. msgActions is assigned
  // synchronously right after createSend returns, before any user interaction.
  let msgActions: MessageActions;
  // Send-net-resilience slice 3: the context-head capture (debate-4 finding
  // 7 (amended 2026-10-09)) — the resident transcript's tail for a session.
  // Null (never a fabricated head) when the session's window is not resident.
  const captureHead = (sid: string): OutboxContextHead | null => {
    const order = state.messages[sid]?.order;
    if (!order) return null;
    return { sessionId: sid, lastMessageId: order.length ? order[order.length - 1] : null, count: order.length };
  };
  // The outbox seam bound to the real lib/outbox module (the BLK-A3 gate in
  // createSend's admission path + the replacement controller below).
  const outboxDeps = {
    save: (input: {
      intentId: string;
      sessionId: string;
      payload: OutboxPayload;
      capturedHead: OutboxContextHead | null;
    }): Promise<OutboxSaveResult> => saveGesture(input),
    markAdmitted,
    captureHead,
  };
  const { send, sendPolicy, escalateQueuedItem, retrySameMessage, retryQueuedItem, resendText, dispatchQueuedItem } = createSend({
    sessionId: () => props.sessionId,
    draft: () => !!props.draft,
    ensureSession,
    // Create-certainty Slice 2 (§3.3): the ONE navigation of an uninterrupted
    // draft send — extracted from the low-level create action so ownership
    // transfer runs first (createSend: scoped modern transfer / legacy sweep)
    // and navigation happens at most once, before the admission tail. Same
    // gestures the old in-create navigation performed (setSelectedId flips
    // draft→live + syncUrl; openSession reserves the message slot).
    materializeSession: (id) => {
      setSelectedId(id);
      void openSession(id);
    },
    input,
    setInput,
    readyToSend,
    working,
    queueMode,
    selectionFor,
    awaitAgent: (sid, opts) => awaitSendAgent(sid, opts),
    resolveAgent: (sid) => resolveAgentForSession(sid),
    adoptDraftAgent,
    models,
    loadModels,
    // migrateModelPick is referenced lazily (via this closure) rather than
    // passed by value: pre-extraction it was only read inside send(), so some
    // ChatView test files mock ../../src/models without exporting it. A direct
    // pass would dereference the binding at component-construction and trip
    // vitest's mock-proxy validation in those tests; the closure defers the
    // read to send()-time, preserving the original lazy-reference semantics.
    migrateModelPick: (from, to) => migrateModelPick(from, to),
    curModel,
    enqueue,
    // Send-reliability slice 2: authoritative queue list for the
    // reconcile-first recovery path (enqueue response lost), and the
    // live-upload gate (no partial send while an attachment upload runs).
    fetchQueue,
    // Slice 3 (intent recovery): true while the lifecycle snapshot says
    // OpenCode is down (down_since set — the daemon observed the death). The
    // send/dispatch failure paths read it to tie a /oc proxy 502 to the down
    // state with explicit copy instead of a generic upstream error.
    opencodeDown: () => !!snapshot()?.down_since,
    // Slice 3 (intent recovery): records the outcome of a RETRIED queue item
    // (QueueChip Retry button → createSend.retryQueuedItem). Same queue
    // resolve the drainer uses; aliased through a closure so the dep stays
    // optional in the factory (minimal harnesses omit it and the retry
    // refuses loudly instead of firing a blind POST).
    resolveQueued: (sid, itemId, state, detail) => resolveQueued(sid, itemId, state, detail),
    // G2 custody-bypass fix (2026-10-27, annex-2 §2 + b-F1): the
    // dispatch-ownership TRI-STATE read + its live refresh, threaded into
    // createSend's queue-item retry execution guard — the retry refuses
    // (never direct-POSTs prompt_async) while the daemon owns dispatch
    // ("modern") AND when the click-time probe cannot establish the mode
    // ("unknown" — every /vh/version probe failed; an unestablishable mode
    // is not legacy evidence). Only "legacy-confirmed" (a successfully
    // observed legacy response, including the capability-absent 200)
    // proceeds, re-checked after every await in the retry window. Same two
    // switches as the drainer's observeOnly gate above, read as the tri-state.
    dispatchMode,
    refreshDispatchMode,
    // Queue-policy B2: the policy-capability read (queueDispatchMode's
    // queuePolicyCapable — /vh/version advertises queueDispatchPolicyVersion
    // only while the policy scheduler is active) + the pending-chip Send-now
    // escalation seam (queue.ts escalateQueued — admission-grade POST; the
    // controller owns the gesture guard + error mapping).
    queuePolicyCapable,
    escalate: (sid, itemId) => escalateQueued(sid, itemId),
    uploading: att.uploading,
    isSending,
    setSending,
    // Send-net-resilience slice 3: the BLK-A3 outbox gate (gesture save before
    // admission; blocking "not saved" state on storage failure; capture-
    // compare stale-context gate).
    outbox: outboxDeps,
    userScrolledUp,
    jumpToLatest,
    pushHistory,
    resetHistory: () => hist.resetHistory(),
    pushNotification,
    undo: () => msgActions.undo(),
    redo: () => msgActions.redo(),
    attachments: att.attachments,
    setAttachments: att.setAttachments,
    flushPendingAttachments: att.flushPendingAttachments,
    inlineFiles: att.inlineFiles,
    uploadFile: att.uploadFile,
    draftKey,
  });
  msgActions = createMessageActions({
    sessionId: () => props.sessionId,
    resendText,
  });

  // Wire the extracted drain state machine to ChatView's closures. The drainer
  // owns the `draining` flag + sending-guard lifecycle; the actual POST +
  // outcome classification + scroll/notification side effects live in
  // createSend's dispatchQueuedItem — the dispatch closure is now a plain
  // forward (config capture + field unpacking moved into that method).
  const queueDrainer = createQueueDrainer({
    canDrain: () => !props.draft && !working(),
    getId: () => props.sessionId,
    claim: claimQueued,
    dispatch: (id, claimed, signal) => dispatchQueuedItem(id, claimed, signal),
    resolve: resolveQueued,
    setSending,
    isSending,
    // Send-net-resilience slice 3: when the daemon owns dispatch (capability
    // advertised on /vh/version, or a claim/resolve was refused with 409
    // queue_custody_active), this drainer stands down — observe-only
    // projection; the daemon's custody drain owns claim/POST/resolve.
    observeOnly: projectionActive,
    onResolved: (id) => void fetchQueue(id),
  });
  // C7: the queue-synchronization effects (drain-trigger on busy→idle + idle-
  // open-with-queue, session-open migrate+fetch, stream-reconnect refresh, the
  // ~5s poll while there is queue state, and the focus/visibility refresh +
  // cleanup) are extracted to ./chat/createQueueSync so they can be exercised
  // in isolation. Side-effect-only — it returns nothing; the queue-rendering
  // JSX below reads the cache directly from ../queue. The drainer itself stays
  // here (above); this factory only arms it via the `drain` dep.
  // The outbox-reconcile surface this view owns — ONE closure reused by the
  // session-open/focus effects (via createQueueSync's dep) AND the
  // convergence cascade's queue-reconcile trigger (below): the unified
  // trigger contract (slice A) — no third caller.
  const reconcileOutboxFor = (id: string) =>
    reconcileOutboxSession(id, {
      fetchList: fetchQueue,
      enqueue: (sid, input) => enqueue(sid, input),
      currentHead: captureHead,
    });
  // Slice A (send-net-resilience): register the cascade's queue-reconcile
  // trigger — fired when a convergence pass completes (stream-live reconnect,
  // server ring-gap, any converging recovery). Token-guarded so a stale
  // cleanup (session-switch remount) can never clear a newer registration.
  const cascadeTriggerToken = setQueueReconcileTrigger(() => {
    const id = props.sessionId;
    if (!id || props.draft) return;
    void reconcileOutboxFor(id).catch(() => {});
    void fetchQueue(id);
  });
  onCleanup(() => clearQueueReconcileTrigger(cascadeTriggerToken));
  createQueueSync({
    sessionId: () => props.sessionId,
    draft: () => !!props.draft,
    working,
    streamStatus: () => state.status,
    queueFor,
    hasQueueState,
    migrateLegacyQueue,
    fetchQueue,
    drain: () => queueDrainer.drain(),
    // Send-net-resilience slice 3: outbox reconcile on session open + focus
    // (re-admission of un-admitted gestures under their original intentId /
    // stale-context surfacing / pruning) + the dispatch-mode advertisement
    // refresh (the observe-only feature-detect).
    reconcileOutbox: reconcileOutboxFor,
    refreshDispatchMode,
    // Slice A (send-net-resilience): the stream-live reconnect reconcile
    // routes through the convergence cascade (it fires the trigger registered
    // above once the post-reconnect tree baseline converges).
    notifyStreamLive,
  });

  // Send-net-resilience slice 3: the ambiguous-replacement controller (the
  // one-tap "Send new message" off an AmbiguousDelivery chip — a NEW gesture:
  // fresh intentId, head recaptured at tap, BLK-A3 outbox gate, and the
  // original item marked ambiguous_replacement_requested).
  const ambiguousReplace = createAmbiguousReplacement({
    sessionId: () => props.sessionId,
    enqueue: (sid, input) => enqueue(sid, input),
    captureHead,
    notify: pushNotification,
  });

  return (
    <div class="chat" classList={{ draft: props.draft }}>
      <Show when={props.draft}>
        <div class="chat-hero">
          <BrandMark class="chat-hero-mark" />
          <h2 class="chat-hero-title">Start a new session</h2>
          <p class="chat-hero-sub">
            Type your first message below — the session is created when you send.
          </p>
        </div>
      </Show>
      <Show when={!props.draft}>
      <div class="chat-main" ref={chatMainEl}>
        {/*
          E-ink paging toolbar (UX Slice 1): a RESERVED in-flow row (see
          ChatPagingControls.module.css — .chat-main is a flex column, so
          .chat-scroll yields the height; no occlusion of transcript content
          or the bottom-anchored pills). Mounted ONLY under the display
          profile — OFF never mounts these controls or their listeners (the
          OFF render/event path is unchanged). Inside .chat-main so the
          input-provenance sensors cover its buttons. Turn navigation renders
          only on narrow viewports (the desktop dot navigator covers desktop)
          through the SAME navigator machinery; an effective instant jump
          establishes reading intent via createNavigator's onInstantJump seam.
          Device-feedback round 2: the toolbar renders Prev/Next only — its
          Latest button was removed as a redundant duplicate of the "↓ Latest"
          pill (.jump below, untouched); the "New below" chip carries the
          toolbar's jump-to-latest when parked (same jumpToLatest).
        */}
        <Show when={einkProfile() && !focusMode() && messages().length > 0}>
          <ChatPagingControls
            onPrevPage={() => applyPage(-1)}
            onNextPage={() => applyPage(1)}
            onLatest={jumpToLatest}
            newBelowLabel={newBelowLabel}
            turnNav={
              showTurnNav()
                ? {
                    onPrevTurn: () => stepTurn(-1),
                    onNextTurn: () => stepTurn(1),
                    position: turnPosition,
                  }
                : undefined
            }
          />
        </Show>
      <div class="chat-scroll" ref={scrollEl} onScroll={onScrolled}>
        <div class="chat-content" ref={contentEl} classList={{ ready: revealed() }}>
          {/* Phase-4 load-older affordance. Rendered only when the server says
              older messages exist (`hasOlder`) AND a resident transcript is
              present AND this is not a draft. The top sentinel is observed by
              `loadMoreObserver` (IntersectionObserver, root: scrollEl). The
              "Load older" button is a manual fallback for touch / no-IO-support
              / when the user prefers an explicit signal. NO mask-image /
              backdrop-filter / contain / content-visibility on this surface
              (WebRender heat risk on always-present scroll containers). */}
          <Show when={hasOlder() && messages().length > 0 && !props.draft}>
            <div class="load-more-top">
              <Show when={loadingOlder()}>
                <span class="load-more-spinner"><Spinner size={14} /></span>
              </Show>
              <button
                type="button"
                class="load-more-btn"
                onClick={() => void onLoadOlder()}
                disabled={loadingOlder()}
              >
                {loadingOlder() ? "Loading…" : "Load older"}
              </button>
              <div
                ref={(el: HTMLDivElement) => {
                  topSentinelEl = el;
                  if (loadMoreObserver) loadMoreObserver.observe(el);
                }}
                class="load-more-sentinel"
                aria-hidden="true"
              />
            </div>
          </Show>
          <For each={messages()}>
            {(m, i) => (
              <MessageRow
                message={m}
                index={i}
                messageCount={() => messages().length}
                scrollRoot={() => scrollEl}
                messageFailed={messageFailed}
                inspected={() => msgActions.inspectId() === m.id}
                onToggleInspect={() => msgActions.toggleInspect(m.id)}
                onCopyText={() => msgActions.copyMessage(m)}
                onCopyWithThinking={() => msgActions.copyMessageWithThinking(m)}
                onFork={() => msgActions.fork(m.id)}
                onRetry={() => msgActions.retry(m)}
                inspectText={() => msgActions.inspectText(m)}
                run={() => runView(i())}
                onToggleRun={() => toggleRun(i())}
              />
            )}
          </For>
          {/* Transcript-level states: a loading hint while the first snapshot
              is in flight (slot reserved but not yet delivered), an empty hint
              once delivered-and-empty, or a failure hint if the background
              hydration errored. openSession pre-reserves a truthy-but-empty
              slot, so we key off `delivered` (messagesDelivered) / `messageFailed`,
              NOT sm() truthiness — otherwise "No messages" flashes before the
              snapshot lands. Per-message errors render inline above.

              Note on `messageFailed`: the reveal gate (`revealed()`) already
              unhides the transcript on failure so partial content is visible.
              This empty-state hint only renders when messages().length === 0 —
              so a FAILED fetch with NO partial content surfaces an explicit
              error rather than a blank/ambiguous "Loading…" that would never
              resolve (messages.loaded never arrives on failure). A non-empty
              failed transcript shows the streamed content; the inline role=alert
              is omitted there to avoid covering real messages. */}
          <Show when={messages().length === 0 && !working()}>
            <Switch>
              <Match when={messageFailed()}>
                <div class="chat-empty chat-error" role="alert">
                  Couldn’t load this conversation. Select it again to retry.
                </div>
              </Match>
              <Match when={delivered()}>
                <div class="chat-empty">No messages in this session yet.</div>
              </Match>
              <Match when={true}>
                <div class="chat-empty" role="status" aria-live="polite">Loading conversation…</div>
              </Match>
            </Switch>
          </Show>
          {/*
            Pending-input surfaces (QuestionCard / PermissionCard) render as the
            LAST item inside the chat-stream content container, not in a fixed
            bottom `.perms` strip. The PendingInput host owns the in-stream
            placement, the IntersectionObserver-driven jump pill (root =
            .chat-scroll), and is payload-agnostic — QuestionCard and
            PermissionCard plug in as children (composition, not a generic
            single-renderer). Questions render before permissions (arrival order
            is hard to track across two collections, but a session blocks on one
            item at a time in practice).
          */}
          <Show when={blockerActive() && !focusMode()}>
            <PendingInput
              scrollRoot={() => scrollEl}
              pillMount={() => chatMainEl}
              pillLabel={() => (pendingQuestions().length > 0 ? "Answer needed" : "Permission requested")}
              onJump={jumpToLatest}
              onHoldChange={(h) => setHoldActive(h)}
            >
              <For each={pendingQuestions()}>{(q) => <QuestionCard question={q as any} />}</For>
              <For each={pendingPermissions()}>{(p) => <PermissionCard sessionID={props.sessionId} perm={p} />}</For>
            </PendingInput>
          </Show>
        </div>
      </div>
        {/*
          Switch → ready loading overlay (sibling of .chat-scroll inside
          .chat-main — deliberately NOT inside .chat-content, which is hidden by
          the `ready` class). Covers the heavy-render window for a large session
          and hides the instant `revealed` flips. Gated on `revealed()` (not bare
          `ready()`) so the overlay stays up for the WHOLE partial-hydration
          window — without this the transcript would visibly populate behind a
          transparent overlay. See .chat-loading styles for the GPU-cheap
          rationale (no mask/backdrop-filter/contain/content-visibility).
        */}
        <Show when={!props.draft && !revealed() && showLoading()}>
          <div class="chat-loading" role="status" aria-live="polite">
            <Spinner size={20} />
            <span class="chat-loading-text">Loading…</span>
          </div>
        </Show>
        <ChatNavigator navigator={navigator} />
        {/*
          Local "following latest" cue (slice b). The only tail-anchored signal
          used to be the ABSENCE of the "↓ Latest" button. This adds a subtle
          positive indicator when the viewport is live-anchored to the tail.
          `following` is per-device (NOT synced), so this is a purely local cue.
          It's the complement of the jump button below: following() shows the live
          indicator; !following() shows "↓ Latest" — the two never render together,
          so they share the same anchor spot without conflict. Gated off drafts (a
          draft has no transcript to be "live" on). GPU-cheap: a tiny static pill
          with a slow opacity/scale pulse on a 7px dot only (no backdrop-filter,
          mask-image, or per-element contain/content-visibility — see AGENTS.md).

          Anchor: these are children of .chat-main (the scroll viewport), not of
          .chat (the whole column incl. the composer), so position:absolute bottom
          is measured from the scroll-area bottom — the pill sits just above where
          the composer begins, never on the textarea. See .jump/.chat-live styles.
        */}
        <Show when={following() && working() && !focusMode() && messages().length > 0}>
          <div class="chat-live" role="status" aria-label="Following latest">
            <span class="chat-live-dot" aria-hidden="true" />
            <span class="chat-live-text">Live</span>
          </div>
        </Show>

        <Show when={!following() && !focusMode() && messages().length > 0 && !blockerActive()}>
          <button type="button" class="jump" onClick={jumpToLatest}>
            <Icon name="arrowDown" size={14} /> Latest
          </button>
        </Show>
      </div>
      </Show>

      <ChatTasksStatus
        sessionId={props.sessionId}
        draft={props.draft}
        working={working}
        verb={verb}
        verbElapsed={verbElapsed}
        workingAriaLabel={workingAriaLabel}
      />

      {/* Send-net-resilience slice 3: the BLK-A3 blocking persistent
          "not saved — copy your text" banner (armed by the outbox module when
          a gesture's IDB save failed — storage unavailable / quota /
          eviction; the composer retains the text). Rendered above the
          composer so it is impossible to miss while composing. */}
      <OutboxStorageBanner />

      <Composer
        draft={() => !!props.draft}
        sessionId={() => props.sessionId}
        isChild={isChild}
        parentId={parentId}
        onOpenParent={openParent}
        input={input}
        setInput={setInput}
        focusMode={focusMode}
        setFocusMode={setFocusMode}
        working={working}
        sending={sending}
        sendInFlight={sendInFlight}
        readyToSend={readyToSend}
        curModel={curModel}
        curVariant={curVariant}
        modelDialog={modelDialog}
        setModelDialog={setModelDialog}
        ac={ac}
        att={att}
        paste={paste}
        hist={hist}
        recovery={recovery}
        send={send}
        sendPolicy={sendPolicy}
        escalateQueuedItem={(q) => void escalateQueuedItem(props.sessionId, q)}
        retrySame={retrySameMessage}
        // Slice 3 (intent recovery): QueueChip's Retry button → guarded
        // same-messageID re-send of an outcome-unknown queue item (explicit
        // user action only — never automatic; failed items are refused).
        retryQueuedItem={(q) => void retryQueuedItem(props.sessionId, q)}
        // Send-net-resilience slice 3: the AmbiguousDelivery chip (Wait /
        // Copy text / Send new message with the verbatim two-message
        // warning) replaces the generic unknown chip for marked items.
        ambiguousTap={(q) => ambiguousReplace.tap(q)}
        ambiguousReplace={(q) => void ambiguousReplace.replace(q)}
        ambiguousReplacementFor={(q) => !!replacementRequestedFor(q.intentId)}
        removeQueuedItem={(id) => void removeQueued(props.sessionId, id)}
        abort={msgActions.abort}
        sessions={() => state.sessions}
        openSession={openLinkedSession}
        refTa={(el) => (taRef = el)}
        refMirror={(el) => (mirrorRef = el)}
        refFileInput={(el) => (fileInputRef = el)}
        onPickFile={() => fileInputRef?.click()}
      />
    </div>
  );
}
