import { createEffect, createMemo, createResource, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { createStore } from "solid-js/store";
import { renderMarkdown } from "../render";
import { renderStreamMd } from "../lib/md";
import { StreamMd } from "../lib/streamMd";
import { placeStreamCaret } from "../lib/streamCaret";
import { renderMathIn } from "../lib/math";
import { einkProfile, streamLive } from "../prefs";
import { openFileAt } from "../code/frame";
import { looksLikePath } from "../lib/pathlike";
import { addCodeCopyButtons, linkifyPaths, splitMermaid, tagInlineCodePaths } from "../lib/markdownEnhance";
import type { Part } from "../types";
import Icon from "./Icon";
import { ToolPart } from "./ToolPart";
import MermaidViewer from "./MermaidViewer";
import { EinkSurfacePaging } from "./EinkSurfacePaging";
import { isStepPart, stepChipLabel, type StepTail } from "./chat/assistantRun";
import styles from "./Part.module.css";

// Per-part expand state, keyed by part id and held OUTSIDE the components.
// The chat re-groups parts into fresh arrays as a turn streams, which re-creates
// the row components — local open signals would reset on every new token (a
// manually-expanded Thinking/tool would snap shut). Keying by id here makes the
// toggle survive that churn.
const [partOpen, setPartOpenStore] = createStore<Record<string, boolean>>({});
export { partOpen };
export const setPartOpen = (id: string, v: boolean) => setPartOpenStore(id, v);

// E-ink profile live-escape state, keyed by part id and held outside the
// components for the same reason as `partOpen` above (streaming re-groups
// parts into fresh arrays, re-creating row components). While the e-ink
// display profile holds streaming markdown back (settled-part default, see
// Markdown below), the user can still watch ONE part stream live. Deliberately
// session-ephemeral: plain module state, never persisted, and neither the
// profile signal nor the saved streamLive preference is ever written through
// it. Keyed by part id so the escape covers exactly the part it was clicked
// on and every NEW streaming part starts held back again (the profile default).
const [einkLiveParts, setEinkLiveParts] = createStore<Record<string, boolean>>({});

// E-ink profile settle-lifecycle bridge (auto-follow on settle): while the
// profile holds streaming content back, the tail's layout moves in ONE-SHOT
// lifecycle jumps — the working indication mounting, a held-back block
// settling into its full content — instead of the live path's continuous
// growth. The content ResizeObserver already re-pins a following viewport on
// those height changes; this seam closes the remaining gap for a viewport
// whose following was dropped WITHOUT reader intent (the same churn frames
// the existing recoveries service): at each lifecycle event, ChatView
// re-engages through the existing follow path and pins INSTANTLY. ChatView
// registers ONE listener here (the same late-binding pattern as
// bindChatTail). Profile OFF never emits — live-path behavior is unchanged.
let einkSettleListener: (() => void) | undefined;
export function bindEinkSettleListener(fn: () => void): () => void {
  einkSettleListener = fn;
  return () => {
    einkSettleListener = undefined;
  };
}
function emitEinkSettle() {
  if (!einkProfile()) return; // profile-scoped: OFF never reaches ChatView
  einkSettleListener?.();
}

// E-ink live-escape bridge (the escape's mirror of the settle seam above):
// EinkWorking's Show-live click is about to swap the held-back chip for the
// live .md-stream — an APP-DRIVEN presentation transition, not reader scroll
// input. The tap itself stamped ChatView's Approach-A input provenance
// (pointerdown over .chat-main fires for button taps too), and the swap's
// layout churn can classify as a user-scroll-away while that stamp is fresh
// — arming the DURABLE inputBackedAway veto + reading-parked mode, which
// vetoes every recovery (busy→idle, settle-glue, RO re-pins) and strands the
// escaped reader off-tail (the e2e scroll-follow test 21 CI failure). ChatView
// registers ONE listener here that clears the stamp at the escape, the same
// idiom jumpToLatest uses for app-driven viewport actions. Profile OFF never
// emits — the button only exists under the profile (double gate).
let einkEscapeListener: (() => void) | undefined;
export function bindEinkEscapeListener(fn: () => void): () => void {
  einkEscapeListener = fn;
  return () => {
    einkEscapeListener = undefined;
  };
}
function emitEinkEscape() {
  if (!einkProfile()) return; // profile-scoped: OFF never reaches ChatView
  einkEscapeListener?.();
}

// One prose segment: daemon-rendered, syntax-highlighted HTML with copy buttons
// and clickable file paths.
export function MarkdownHtml(props: { text: string; live?: boolean }) {
  const [html] = createResource(
    () => props.text,
    (t) => renderMarkdown(t),
  );
  // Instant client-rendered fallback (same renderer as the live stream) shown
  // until the server HTML (chroma highlighting + sanitization) arrives and
  // silently upgrades it. Used for history too — opening a session otherwise
  // flashed RAW text → rendered as each block's /vh/render round-trip resolved.
  // The cost is bounded: only on-screen parts mount (Deferred), so this is a
  // handful of parses, not the whole transcript.
  const clientMd = createMemo(() => renderStreamMd(props.text));
  let ref: HTMLDivElement | undefined;
  createEffect(() => {
    if (html())
      queueMicrotask(() => {
        renderMathIn(ref); // LaTeX → MathML before linkifying (skips code/links)
        addCodeCopyButtons(ref);
        linkifyPaths(ref);
        tagInlineCodePaths(ref);
      });
  });
  const onClick = (e: MouseEvent) => {
    const tgt = e.target as HTMLElement;
    // Ctrl/Cmd-click a path-like inline code span (`src/foo.ts`) opens it — like
    // an editor's go-to. (Linkified .filepath spans, below, open on a plain click.)
    if (e.metaKey || e.ctrlKey) {
      const codeEl = tgt.closest("code") as HTMLElement | null;
      if (codeEl && !codeEl.closest("pre")) {
        const txt = (codeEl.textContent || "").trim();
        if (looksLikePath(txt)) {
          e.preventDefault();
          openFileAt(txt);
          return;
        }
      }
    }
    const t = tgt.closest(".filepath") as HTMLElement | null;
    if (t?.dataset.path) openFileAt(t.dataset.path, t.dataset.line ? Number(t.dataset.line) : undefined);
  };
  return (
    <Show
      when={html()}
      fallback={<div class="md" innerHTML={clientMd()} />}
    >
      <div class="md" ref={ref} innerHTML={html()!} onClick={onClick} />
    </Show>
  );
}

// Markdown block: while streaming, show raw growing text (live mode) or hold it
// back entirely (block-by-block mode — the Working… shimmer covers progress).
// Once settled, render prose server-side and any mermaid fences as diagrams.
// While streaming, render markdown live on the client (debounced — re-parsing
// the whole text per token is O(n²)) so the in-flight reply is formatted, not
// raw. The settled view re-renders it server-side (highlighting + mermaid).
// E-ink profile: while the profile is on, a streaming block is held back by
// default and shows a static working indication instead — the same
// presentation semantics as the existing not-live-previewed path (content
// appears settled; no ~5fps live preview churn) — with a profile-local
// escape (EinkWorking's button) back to the live engine below.
function Markdown(props: { text: string; settled: boolean; caret?: boolean; partId: string }) {
  // Captured at creation: true only for a block that started while streaming
  // (the message the user is watching). History blocks are created already
  // settled → false → cheap raw fallback (no per-block client parse on load).
  const live = !props.settled;
  // True while the e-ink profile holds this streaming block back (not escaped
  // to live). Profile off → always false → the inner Show below is a
  // pass-through and profile-OFF rendering is byte-identical.
  const einkHoldBack = () => einkProfile() && !einkLiveParts[props.partId];
  const streamingView = () => (
    // Outer Show: with the saved streaming pref off AND the profile off, this
    // stays the historical empty hold-back (block-by-block — the message-level
    // Working pill covers progress). Reactively resolved so toggling either
    // signal mid-stream still lands on the right presentation.
    <Show when={streamLive() || einkProfile()} fallback={<></>}>
      <Show when={!einkHoldBack()} fallback={<EinkWorking partId={props.partId} />}>
        <MarkdownLive text={props.text} caret={props.caret} settled={props.settled} />
      </Show>
    </Show>
  );
  // Settle lifecycle → tail re-glue seam (profile ON only; see the bridge at
  // the module top). Fires on the unsettled→settled TRANSITION — a block
  // mounted already-settled (history hydration) has prev===undefined and never
  // fires — so ChatView can re-engage following and pin in the SAME flush the
  // full held-back content lands (the content RO covers the already-following
  // viewport; this closes the one-shot swap for a non-intent-dropped one).
  createEffect(
    on(
      () => props.settled,
      (s, prev) => {
        if (s && prev === false) emitEinkSettle();
      },
    ),
  );
  return (
    <Show when={props.settled} fallback={streamingView()}>
      <For each={splitMermaid(props.text)}>
        {(seg) => (seg.type === "mermaid" ? <MermaidViewer src={seg.content} /> : <MarkdownHtml text={seg.content} live={live} />)}
      </For>
    </Show>
  );
}

// The live streaming engine (the existing ~5fps coalesced client render),
// extracted into its own component so the e-ink hold-back Show can mount and
// unmount it cleanly: engine/host/caret state must be created fresh per mount,
// never reused across a hold-back ↔ live flip. Body is the verbatim former
// inline streamingView — no behavior change.
function MarkdownLive(props: { text: string; settled: boolean; caret?: boolean }) {
  let host: HTMLDivElement | undefined;
  let engine: StreamMd | undefined;
  // A detached caret node re-attached after each render (the active block is
  // rebuilt each render, which removes it), placed at the end of the last line.
  const caretEl = document.createElement("span");
  caretEl.className = "stream-caret";
  caretEl.setAttribute("aria-hidden", "true");

  // Render via the incremental engine, coalesced to a fixed rate and only when
  // the text actually changes (idle between deltas). 5fps keeps the live
  // formatted reveal smooth while bounding paint work per second.
  const FRAME_MS = 200; // ~5fps
  let timer: number | undefined;
  let lastRender = 0;
  // `force` re-formats the trailing block on demand (used on tab-resume so
  // inline markdown snaps in with the raw text, not up to REPARSE_MS later).
  // Steady-state flushes pass false and stay throttled by the REPARSE_MS cap
  // (heat guardrail — forced reparse is once-per-resume, never per-frame).
  const flush = (force = false) => {
    timer = undefined;
    if (!host) return;
    lastRender = performance.now();
    (engine ||= new StreamMd(host)).push(props.text, lastRender, force);
    if (props.caret) placeStreamCaret(host, caretEl);
  };
  createEffect(() => {
    void props.text;  // re-run as deltas arrive
    void props.caret; // and when this stops/starts being the tail
    if (props.settled || timer !== undefined) return; // a render is already queued — coalesce
    timer = window.setTimeout(flush, Math.max(0, FRAME_MS - (performance.now() - lastRender)));
  });
  // Snap-on-resume: while the tab is hidden the browser throttles setTimeout
  // to ≥1s (intensive throttling → ~once/30s), so flush() rarely fires and the
  // rendered length falls behind the store's text. On return to visible, cancel
  // any queued (throttled) tick and flush now — StreamMd.push drains an
  // arbitrarily large delta in one call, so the part snaps to the latest text
  // in a single frame instead of slowly floating in.
  const onVisible = () => {
    if (document.visibilityState !== "visible") return;
    if (props.settled) return; // live engine is unmounted on settle — nothing to snap
    if (timer === undefined) return; // nothing queued → renderer is current, nothing to snap
    clearTimeout(timer);
    timer = undefined;
    flush(true);
  };
  document.addEventListener("visibilitychange", onVisible);
  onCleanup(() => {
    document.removeEventListener("visibilitychange", onVisible);
    if (timer !== undefined) clearTimeout(timer);
  });
  return <div class="md md-stream" ref={host} />;
}

// Held-back streaming presentation under the e-ink profile: a static,
// accessible working indication plus the profile-local live escape. The
// indication is deliberately motion-free (glyph + text): the e-ink themes'
// kill-switch nulls CSS animation/transition, so legibility must not depend
// on motion. Rendered ONLY while the profile is on and the block unsettled —
// profile off never mounts any of this (OFF behavior of the affordance:
// absent).
function EinkWorking(props: { partId: string }) {
  // Mount = a held-back block appeared at the tail (turn start / a new
  // streaming part): emit the settle-lifecycle event so a following viewport
  // re-glues in this flush and the indication is never left below the fold
  // (profile ON only — emitEinkSettle gates on the profile).
  onMount(emitEinkSettle);
  return (
    <div class={styles["eink-working"]} data-eink="working">
      <span class={styles["eink-working-glyph"]} aria-hidden="true">●</span>
      <span class={styles["eink-working-text"]} role="status">Working…</span>
      <button
        type="button"
        class={styles["eink-live-btn"]}
        data-eink="show-live"
        title="Watch this reply stream live (keeps the e-ink profile on)"
        onClick={() => {
          setEinkLiveParts(props.partId, true);
          emitEinkEscape(); // the tap is not scroll provenance — see the bridge above
        }}
      >
        Show live
      </button>
    </div>
  );
}

// Reasoning block with a live "thinking" duration. While the part is still
// streaming the timer ticks (created → now); once it ends it shows the total.
// (Under the e-ink profile the ticker is quiet — see the effect below: static
// elapsed while live, the settle transition carries the final update.)
function ReasoningPart(props: { part: Part; settled: boolean; tail?: boolean }) {
  const start = () => props.part.time?.start;
  const end = () => props.part.time?.end;
  const live = () => !props.settled && !end();
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!live() || !start()) return;
    // E-ink display profile (UX Slice 4 — quiet UI): a per-second duration
    // repaint is gratuitous churn on a slow-refresh panel. Under the profile
    // the elapsed time is STATIC: one meaningful refresh at the moment the
    // ticker goes quiet, then no interval. Quiet ≠ silent — the settle
    // transition still updates the label (elapsed() switches to time.end),
    // and a profile flip re-runs this effect (ticking resumes under OFF).
    if (einkProfile()) {
      setNow(Date.now());
      return;
    }
    const t = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(t));
  });
  const elapsed = () => {
    const s = start();
    if (!s) return "";
    // Settled with no end — an orphaned tail (the instance died mid-thought;
    // the cross-stream completion bridge stamped the MESSAGE terminal, but
    // nothing will ever stamp this part's time.end). The true duration is
    // unknown: `now` froze at component creation, so the fallback below would
    // show a bogus frozen (page-load − start) delta that grows with every
    // reload. Render nothing — unknown, not fabricated.
    if (!live() && !end()) return "";
    const secs = Math.max(0, Math.round(((end() ?? now()) - s) / 1000));
    return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
  };
  // Controlled (not native <details>) so the open state lives in the id-keyed
  // store and survives streaming re-renders. Default open only for the tail (the
  // live thinking) — no truncated snippet in the header; the body is the content.
  const expanded = () => partOpen[props.part.id] ?? !!props.tail;
  const toggle = () => setPartOpen(props.part.id, !expanded());
  // Keep the body mounted once opened so the close animation has content.
  const [revealed, setRevealed] = createSignal(expanded());
  createEffect(() => {
    if (expanded()) setRevealed(true);
  });
  // Bounded, scrollable body that sticks to the bottom while streaming — unless
  // the user scrolled up (then it stays put). A ResizeObserver on the content
  // re-anchors when new tokens grow it; onScroll tracks whether we're stuck.
  let bodyEl: HTMLDivElement | undefined;
  let contentEl: HTMLDivElement | undefined;
  let stick = true;
  const onScroll = () => {
    const e = bodyEl;
    if (e) stick = e.scrollHeight - e.scrollTop - e.clientHeight < 24;
  };
  createEffect(() => {
    if (!expanded() || !bodyEl || !contentEl) return;
    stick = true; // (re)opening starts anchored at the bottom
    const ro = new ResizeObserver(() => {
      if (stick && bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
    });
    ro.observe(contentEl);
    onCleanup(() => ro.disconnect());
  });
  return (
    <div class={styles.reasoning} classList={{ open: expanded() }}>
      <button type="button" class="tool-head reasoning-head" onClick={toggle}>
        <span class={styles["tool-ico"]}><Icon name="help" size={13} /></span>
        <span class="tool-name">Thinking</span>
        <span class={styles["tool-subject"]} />
        <Show when={elapsed()}>
          <span class={`tool-dur ${styles["reasoning-time"]}`} classList={{ live: live() }}>{elapsed()}</span>
        </Show>
        <span class={styles["tool-chev"]} classList={{ rot: expanded() }}><Icon name="chevronDown" size={12} /></span>
      </button>
      <div class={styles.disclosure} classList={{ open: expanded() }}>
        <div class={styles["disclosure-clip"]}>
          <Show when={revealed()}>
            <div class="reasoning-body" ref={bodyEl} onScroll={onScroll}>
              <div ref={contentEl}>
                <Markdown text={(props.part.text as string) || ""} settled={props.settled} caret={props.tail} partId={props.part.id} />
              </div>
            </div>
            {/* E-ink profile (UX Slice 3): discrete vertical paging for this
                nested scroller — a RESERVED in-flow row under the bounded
                body, mounted ONLY while the profile is ON. Its action writes
                bodyEl.scrollTop ONLY, so the surrounding transcript never
                moves (nested surfaces page independently); the disclosure
                toggle above is untouched. Overflow-gated by the adapter —
                absent when the thinking fits the bounded body. */}
            <Show when={einkProfile()}>
              <EinkSurfacePaging name="reasoning" axis="y" label="Reasoning paging" target={() => bodyEl} />
            </Show>
          </Show>
        </div>
      </div>
    </div>
  );
}

// Minimal muted marker for structural/metadata part kinds (step-start,
// step-finish, patch, agent, compaction, and any unknown/future kind). These
// parts carry machine bookkeeping — not prose — so they render as a collapsed,
// non-interactive chip instead of verbose content. This is the INV-7 render
// contract: every opencode part kind must render SOMETHING non-empty; none is
// ever silently dropped. A labeled chip is cheap inline DOM (no GPU-hot scroll
// cost — no mask-image/backdrop-filter/contain per AGENTS.md GPU-perf bans).
// `wrap` lets a long label WRAP inside the chip instead of truncating. Step
// chips use it: their explicit token buckets + row elapsed must stay readable
// to the end (the generic 40ch ellipsis hid the trailing elapsed / cache
// buckets in a real browser).
//
// `tail` (optional): the elapsed tail and its tooltip (assistantRun.StepTail),
// ONLY on the row's elapsed carrier. The marker then renders the tail as its
// OWN inline span inside the label — the only wrapped part of the chip — and
// that span carries the tooltip on the app's own tooltip carrier (invariant
// ARG-15, operator decision D1): `data-tip`, read by the single DOM bubble of
// web/src/components/Tooltip.tsx — the app avoids the native `title`, which
// some window managers spawn a window for. The visible text stays exactly the
// label (`elapsed X` | `running`), and the hover text alone names the scope
// (`message elapsed` | `message running`). The span's own native `title` is
// present and EMPTY on purpose — the parent-title block: an element with no
// `title` of its own shows the nearest ancestor's, so without the block the
// marker's full-label tooltip would appear over the app's bubble whenever the
// tail is hovered. The span has no class and no CSS, so the label's line
// breaks are those of the plain text. The marker's own `title` stays the full
// label (INV-7).
//
// The split is keyed on the tail TEXT at the END of the label. The label is
// always `<head> · <tail>` (assistantRun.withElapsed); a label that does not
// end with the tail — never produced, but two reactive inputs could disagree
// for one update — degrades to the plain label, never to a duplicated or
// truncated one. It is evaluated inside the JSX, so it follows the label: an
// in-flight `running` tail becomes `elapsed X` on settle without remounting
// the marker.
function splitTail(label: string, tail: StepTail | undefined): { head: string; tail: StepTail } | null {
  if (!tail || !tail.text || !label.endsWith(tail.text)) return null;
  return { head: label.slice(0, label.length - tail.text.length), tail };
}

function PartMarker(props: { kind: string; icon: string; label: string; wrap?: boolean; tail?: StepTail }) {
  return (
    <div
      class={styles["part-marker"]}
      classList={{ [styles["part-marker-wrap"]]: !!props.wrap }}
      data-kind={props.kind}
      title={props.label}
    >
      <span class={styles["part-marker-ico"]}><Icon name={props.icon} size={11} /></span>
      <span class={styles["part-marker-label"]}>
        <Show when={splitTail(props.label, props.tail)} fallback={props.label}>
          {(s) => (
            <>
              {s().head}
              <span data-tip={s().tail.title} title="">{s().tail.text}</span>
            </>
          )}
        </Show>
      </span>
    </div>
  );
}

// `stepLabel` (optional): the Step chip wording for step-start / step-finish,
// produced by the row that owns the part (MessageParts → assistantRun.
// stepChipLabel: run-wide step number, explicit token buckets, the ROW elapsed
// on the row's last marker). A bare PartView (no row context) falls back to the
// helper's degraded form — buckets only, no number, no elapsed.
// `stepTail` (optional): that ROW elapsed and its tooltip (assistantRun.
// StepTail), ONLY on the row's elapsed carrier — forwarded to both step
// markers, because the carrier can be a step-start (an unpaired start in an
// in-flight row), not only a step-finish. Named `stepTail`, not `tail`: `tail`
// is the streaming-caret flag above. A bare PartView passes none and renders
// as before.
export default function PartView(props: {
  part: Part;
  settled?: boolean;
  tail?: boolean;
  stepLabel?: string;
  stepTail?: StepTail;
}) {
  const p = () => props.part;
  // A part is settled (worth the full markdown render) when the part itself has
  // ended, or when the owning message is settled — user messages never stream,
  // and a completed assistant turn settles all its parts at once.
  const settled = () => props.settled || !!p().time?.end;
  // patch carries a `files` array; surface the count so the marker is informative.
  const patchLabel = () => {
    const files = p().files as unknown[] | undefined;
    const n = Array.isArray(files) ? files.length : 0;
    return n > 0 ? `Patch \u00b7 ${n} file${n === 1 ? "" : "s"}` : "Patch";
  };
  return (
    <Switch>
      <Match when={p().type === "text"}>
        <Markdown text={(p().text as string) || ""} settled={settled()} caret={props.tail} partId={p().id} />
      </Match>
      <Match when={p().type === "reasoning"}>
        <ReasoningPart part={p()} settled={settled()} tail={props.tail} />
      </Match>
      <Match when={p().type === "tool"}>
        <ToolPart part={p()} tail={props.tail} />
      </Match>
      <Match when={p().type === "file"}>
        <div class={styles["file-chip"]}>📎 {(p().filename as string) || (p().mime as string)}</div>
      </Match>
      {/* INV-7 render contract: every remaining part kind renders a defined,
          non-empty marker — none is silently dropped. step-start/step-finish
          are the Step chips: wording comes ONLY from assistantRun.stepChipLabel
          (explicit input/output/reasoning buckets, cache read + write labelled
          separately, NEVER `tokens.total`, plus the row elapsed). The
          pre-grouping label summed every numeric top-level field — including
          `total`, so input/output/reasoning were double-counted — and
          silently ignored the nested cache object. patch/agent/compaction
          surface a one-line summary. `snapshot` is a KEY inside
          step-start/step-finish (not its own type) and `retry` was not
          observed in the live DB — if either ever appears as a type, the
          catch-all below renders it as a labeled marker rather than
          vanishing. */}
      <Match when={p().type === "step-start"}>
        <PartMarker kind="step-start" icon="layers" wrap label={props.stepLabel ?? stepChipLabel(p())} tail={props.stepTail} />
      </Match>
      <Match when={p().type === "step-finish"}>
        <PartMarker kind="step-finish" icon="check" wrap label={props.stepLabel ?? stepChipLabel(p())} tail={props.stepTail} />
      </Match>
      <Match when={p().type === "patch"}>
        <PartMarker kind="patch" icon="code" label={patchLabel()} />
      </Match>
      <Match when={p().type === "agent"}>
        <PartMarker kind="agent" icon="fork" label={`Agent: ${(p().name as string) || ""}`} />
      </Match>
      <Match when={p().type === "compaction"}>
        <PartMarker kind="compaction" icon="layers" label="Compaction" />
      </Match>
      {/* Catch-all: any other/unknown/future kind renders a generic marker so the
          part is visible (not dropped) even if its type is unrecognized. */}
      <Match when={true}>
        <PartMarker kind={String(p().type ?? "unknown")} icon="info" label={String(p().type ?? "unknown")} />
      </Match>
    </Switch>
  );
}

// The run's SINGLE Activity control (assistant-run grouping): one per
// contiguous run. Rendered in-flow by a group (ActivityGroup showHead) or
// hoisted into the head row's chrome (MessageRow). `data-activity-head` is the
// stable hook (module class names are hashed in the built SPA).
export function ActivityHead(props: { open: boolean; onToggle: () => void; count: number; hoisted?: boolean }) {
  return (
    <button
      type="button"
      class={styles["activity-head"]}
      classList={{ [styles["activity-head-hoisted"]]: !!props.hoisted }}
      data-activity-head=""
      aria-expanded={props.open}
      onClick={() => props.onToggle()}
    >
      <Icon name="cpu" size={14} />
      <span class={styles["activity-title"]}>Activity</span>
      <span class={styles["activity-count"]}>{props.count}</span>
      <span class={styles["activity-chev"]} classList={{ rot: props.open }}><Icon name="chevronDown" size={12} /></span>
    </button>
  );
}

// ActivityGroup renders a run of consecutive tool/reasoning/step parts as one
// compact "Activity" timeline (OpenChamber-style): a header that discloses the
// full list with a smooth open/close animation, and per-row expand-to-full-detail
// (every tool, not just some — our deliberate divergence from OpenChamber).
// Step members render as Step chips inside the list.
//
// CONTROLLED disclosure (assistant-run grouping, hazard H3): the group owns NO
// open state of its own. `open` / `onToggle` come from the turn-level state
// ChatView owns (one per assistant turn, keyed by the turn's parentID), so
// every group of a turn — across rows, and across blocks of the turn that a
// boundary row split — discloses together:
//   - `showHead`: this group renders the run's control in-flow (the row's
//     first activity group of a single-row run — the pre-grouping layout);
//   - otherwise the group is headless: the control is hoisted into the row
//     chrome (MessageRow) or lives at an earlier group of the same run.
// `revealed` stays local: rows mount once the run is first opened and stay
// mounted so the collapse animation has content to shrink; a never-opened
// group renders no rows at all (cheap history).
export function ActivityGroup(props: {
  parts: Part[];
  settled: boolean;
  tailId?: string | null;
  open: boolean;
  onToggle: () => void;
  showHead: boolean;
  // Activity rows (tools + reasoning) the run's control discloses in total.
  count: number;
  // Step chip wording per step member (assistantRun.stepChipLabel via the row).
  stepLabel: (part: Part) => string;
  // The elapsed tail + tooltip (assistantRun.StepTail) per step member — the
  // row's elapsed carrier ONLY; undefined everywhere else (ARG-15). Optional:
  // a group without a row context passes none and renders as before.
  stepTail?: (part: Part) => StepTail | undefined;
}) {
  const [revealed, setRevealed] = createSignal(props.open);
  createEffect(() => {
    if (props.open) setRevealed(true);
  });
  return (
    <div class={styles.activity} classList={{ [styles.headless]: !props.showHead }} data-activity="">
      <Show when={props.showHead}>
        <ActivityHead open={props.open} onToggle={props.onToggle} count={props.count} />
      </Show>
      <div class={styles["activity-rows-wrap"]} classList={{ open: props.open }}>
        <div class={styles["activity-rows"]}>
          <Show when={revealed()}>
            <For each={props.parts}>
              {(p) => (
                <Switch>
                  <Match when={p.type === "reasoning"}>
                    <ReasoningPart part={p} settled={props.settled} tail={p.id === props.tailId} />
                  </Match>
                  <Match when={p.type === "tool"}>
                    <ToolPart part={p} tail={p.id === props.tailId} />
                  </Match>
                  <Match when={isStepPart(p)}>
                    <PartView
                      part={p}
                      settled={props.settled}
                      stepLabel={props.stepLabel(p)}
                      stepTail={props.stepTail ? props.stepTail(p) : undefined}
                    />
                  </Match>
                </Switch>
              )}
            </For>
          </Show>
        </div>
      </div>
    </div>
  );
}
