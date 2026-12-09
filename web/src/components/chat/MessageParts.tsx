// MessageParts — extracted from ChatView.tsx (C2 concern).
//
// Groups a single message's parts into render items and renders them. Two
// pieces live here:
//   - groupParts / RenderItem: a PURE helper that walks a message's partOrder
//     and folds consecutive tool/reasoning/step parts into one "activity"
//     group, leaving text/file parts inline. The `key` on each RenderItem is
//     derived from the part-id composition ONLY — it never changes when a
//     part's text grows — so a streaming turn keeps stable keys token-to-token
//     and the row components can be reused instead of recreated.
//   - MessageParts: the SolidJS component that calls groupParts, memoizes the
//     result, and REUSES the wrapper object for an unchanged key (the per-row
//     cache below) so parts update reactively via in-place refs with no
//     flashing/jumping. Also owns the F-SHAPE-B partless-completed safety net.
//
// ASSISTANT-RUN GROUPING (design O3 — docs/ai/chat-activity-grouping.md): a
// message row belongs to an assistant RUN (contiguous same-parentID rows). The
// run owns ONE disclosure state; this component receives it as `run` and
//   - renders the run's control in-flow at the row's FIRST activity group
//     (single-row runs — the pre-grouping layout), or
//   - renders every group headless when the control is hoisted to the row
//     chrome (head row of a multi-row run; MessageRow).
// Step chip wording comes ONLY from assistantRun.stepChipLabel: run-wide step
// numbering, explicit token buckets, and the ROW elapsed rendered once on the
// row's last step marker. The elapsed tail's tooltip comes ONLY from
// assistantRun.elapsedTailTitle (ARG-15).
// The row's prose landmark — the `Response` caption before the row's first
// text when that text answers activity — is decided here too (proseLandmarkId
// below, S3a).
//
// ChatView renders MessageParts INSIDE its outer <For> (one per message row);
// this extraction does not change that — the `.msg[data-mid]` wrapper, gestures,
// Deferred, and row ownership all stay in ChatView / MessageRow.
import { createMemo, For, Show } from "solid-js";
import PartView, { ActivityGroup } from "../Part";
import Spinner from "../Spinner";
import { messageError } from "./messageMeta";
import {
  activityCount,
  elapsedTailTitle,
  indexSteps,
  isMultiRow,
  isStepPart,
  lastStepPartId,
  rowElapsedTail,
  STANDALONE_RUN,
  stepChipLabel,
  type RunView,
  type StepLabelContext,
  type StepTail,
} from "./assistantRun";
import styles from "./MessageParts.module.css";
import { showsSyntheticMarker, syntheticLabel } from "../../lib/msgText";

export type RenderItem = { kind: "part"; part: any; key: string } | { kind: "activity"; parts: any[]; key: string };

// Parts that fold into an Activity group. tool/reasoning are the activity
// itself; step-start/step-finish are bookkeeping markers that bracket a step —
// they are MEMBERS of the group they fall in (the Step chips live inside the
// one shared disclosure) but never count as activity rows.
const ACTIVITY_MEMBER = new Set(["tool", "reasoning", "step-start", "step-finish"]);

// Group a message's parts for rendering: consecutive tool/reasoning/step parts
// fold into one compact "Activity" timeline; text/file parts (and a lone
// reasoning, or a lone Step chip, with no tools) render inline as before.
// Preserves part order (D3: prose/files/markers keep chronological order).
// RenderItem carries a `key` derived from the part-id composition. The key only
// changes when a part is ADDED/REMOVED — not when a part's text grows — so a
// streaming turn keeps the same keys token-to-token, letting MessageParts reuse
// the row components (parts mutate in place; see upsertPart) instead of
// recreating them every token.
export function groupParts(m: any): RenderItem[] {
  const items: RenderItem[] = [];
  let run: any[] = [];
  const flush = () => {
    if (!run.length) return;
    const hasTool = run.some((p) => p?.type === "tool");
    const reasoning = run.filter((p) => p?.type === "reasoning").length;
    // Activity = at least one tool call, or a multi-part thinking stretch.
    // Otherwise every member stays inline (a lone Thinking, lone Step chips):
    // identical to the pre-grouping shape for tool/reasoning-only inputs.
    if (!hasTool && reasoning <= 1) {
      for (const p of run) items.push({ kind: "part", part: p, key: "p:" + p.id });
    } else {
      items.push({ kind: "activity", parts: run, key: "a:" + run.map((p) => p.id).join(",") });
    }
    run = [];
  };
  for (const pid of m.partOrder || []) {
    const p = m.parts[pid];
    if (!p) continue;
    if (ACTIVITY_MEMBER.has(p.type)) run.push(p);
    else {
      flush();
      items.push({ kind: "part", part: p, key: "p:" + p.id });
    }
  }
  flush();
  return items;
}

// A text part that holds prose. Whitespace-only counts as empty — the same
// test the daemon applies to a text part (messageHasContent,
// pkg/state/reducers.go). Used by the prose landmark below.
const hasProse = (text: unknown): boolean => typeof text === "string" && text.trim() !== "";

// The run-level context a row renders under is `RunView` (assistantRun.ts):
// one disclosure state per assistant TURN, owned by ChatView and keyed by the
// turn's parentID (non-contiguous blocks of one turn share it). A multi-row
// run hoists its single control into the head row's chrome (MessageRow), so
// every group in such a run is headless here.

// Renders one message's parts. Memoizes the render-items and REUSES the wrapper
// object for an unchanged key, so the row components persist across streaming
// tokens (no flashing/jumping) and update reactively via the in-place part refs.
export function MessageParts(props: {
  m: any;
  isLastMessage: () => boolean;
  // F-SHAPE-B: session-level hydration failed (state.messagesError[sid]). Drives
  // the failed variant of the partless placeholder so a failed hydration is
  // EXPLICIT (an error hint) rather than an infinite loading spinner.
  failed: () => boolean;
  // Run-level context (assistantRun.RunView) — the run's disclosure state.
  // Optional only for a bare `<MessageParts>` with no ChatView run context
  // (defaults to the standalone single-row context); MessageRow always
  // passes it.
  run?: () => RunView;
  onToggleRun?: () => void;
}) {
  const run = () => props.run?.() ?? STANDALONE_RUN;
  // TRUE for EVERY row of a multi-row run — the head and each continuation
  // alike: the run's ONE control lives in the head row's chrome (MessageRow),
  // so no group of any of its rows renders an in-flow head. FALSE for a
  // single-row run and for a bare MessageParts (STANDALONE_RUN): there the
  // FIRST activity group hosts the in-flow control (see showHead / firstActivityKey).
  const hoisted = () => isMultiRow(run().slot);
  let cache = new Map<string, RenderItem>();
  const items = createMemo(() => {
    const fresh = groupParts(props.m);
    const next = new Map<string, RenderItem>();
    const out = fresh.map((it) => {
      const reused = cache.get(it.key) ?? it;
      next.set(it.key, reused);
      return reused;
    });
    cache = next;
    return out;
  });
  // Settled = presentation-final. Three independent disjuncts:
  //   1. user role — user messages never stream;
  //   2. authoritative completion (time.completed — includes the cross-stream
  //      bridge stamp on the tail);
  //   3. POSITIONAL (2026-08-20 mid-history orphan fix): an assistant message
  //      that is currently NOT the newest in its transcript renders settled.
  //      A generating instance can die mid-turn and the session resumes with a
  //      later message; such a mid-history orphan would otherwise tick its
  //      ReasoningPart timer and stream-caret forever (the bridge stamps only
  //      the LAST assistant message). Pure computation on the reactive
  //      position — NO time.completed is ever written here, so the message
  //      honestly returns to live presentation if ordering later makes it
  //      newest again (revert/delete). Do NOT cache this.
  const settled = () =>
    props.m.info.role === "user" ||
    !!props.m.info.time?.completed ||
    (props.m.info.role === "assistant" && !props.isLastMessage());
  const tailId = () =>
    !settled() && props.isLastMessage() ? props.m.partOrder[props.m.partOrder.length - 1] : null;
  // Step chip wording for THIS row (assistantRun.stepChipLabel is the only
  // source — hazard H4): run-wide numbering from the run's earlier rows, and
  // the ROW elapsed (info.time.created → completed — visible `elapsed X`, or
  // `running` in flight) rendered exactly once, on the row's LAST step marker,
  // in the same visible wording for every row shape. A row without any step
  // marker carries no elapsed chip — the header keeps its own time/cost metrics.
  const stepLabelFor = createMemo(() => {
    const m = props.m;
    const base = run().stepBase;
    const idx = indexSteps(m, base);
    const carrier = lastStepPartId(m);
    const tail = carrier === null ? null : rowElapsedTail(m.info, settled());
    return (part: any): string => {
      const ctx: StepLabelContext = { index: idx.get(part.id) };
      if (carrier !== null && part.id === carrier) ctx.elapsed = tail;
      return stepChipLabel(part, ctx);
    };
  });
  // The TOOLTIP of that elapsed tail (ARG-15, operator decision D1): the scope
  // word rides ONLY here, never in the visible text — `message elapsed` when
  // settled, `message running` in flight — and only on the row's elapsed
  // carrier. It reads the same carrier/tail facts as `stepLabelFor`, so the
  // two never disagree about which marker carries the tail; the marker renders
  // the pair as `data-tip` on the tail's own span (Part.tsx) — the app's own
  // tooltip bubble (web/src/components/Tooltip.tsx), never a native `title`.
  const stepTailFor = createMemo(() => {
    const carrier = lastStepPartId(props.m);
    const tail = carrier === null ? null : rowElapsedTail(props.m.info, settled());
    return (part: any): StepTail | undefined =>
      tail && carrier !== null && part.id === carrier ? { text: tail, title: elapsedTailTitle(tail) } : undefined;
  });
  // The prose landmark (S3a — docs/ai/chat-activity-grouping.md, ARG-17): the
  // id of the row's FIRST text part that can carry the caption, when that
  // text is the model's answer to activity rather than the row's opening.
  // It is labelled iff
  //   - this is a continuation row (`slot.index > 0`: the row exists only
  //     because the model continued after a tool round-trip), OR
  //   - an activity group precedes that text in this row.
  // On a head or standalone row a plain answer (`step-start, text,
  // step-finish`), a lone inline Thinking followed by text, and a text that
  // opens the row stay unlabelled; on a continuation row those same shapes
  // are labelled.
  //
  // Which text part counts as "first" — two kinds are stepped over:
  //   - a `synthetic` part. The flag is a wire property of a text part, set
  //     when the part is created and never changed, so reading it cannot
  //     toggle the caption. At opencode v1.18.14 every writer attaches it to
  //     USER messages (prompt-input expansions, reminders); no assistant-side
  //     writer sets it, so this is defensive.
  //   - a part that is still BLANK once a later text part of the row exists.
  //     Upstream publishes a text part EMPTY (`text-start`), then appends
  //     deltas to that newest part ALONE (`text-delta` targets
  //     ctx.currentText — session/processor.ts), so an older text part is
  //     never filled afterwards: blank and superseded means it stays empty.
  //     The row's NEWEST text part is never stepped over — it is the one that
  //     may still be streaming, so it gets its caption from birth while it is
  //     still empty (the normal case), and its text is deliberately NOT read.
  //     A superseded part's text IS read; that text is final by then (the
  //     daemon's authoritative snapshot precedes any later part's birth, and
  //     the SPA drains buffered appends before a non-append frame).
  // Looks BACKWARD only, over the text's predecessors in `items()`. At most
  // one landmark per row (a `tool → text → tool → text` row labels its first
  // text alone — a known limit, pinned). What an appended part can do: bring
  // the landmark in once (the first text part mounting on a tool-only row
  // arrives WITH its caption) and, if it is a text part born after a never-
  // filled one, take the caption over once, at its own birth. Apart from that
  // one-time hand-over from a part that never filled to the next text part,
  // it never re-creates or toggles a mounted caption or the `.md` it labels
  // (in the hand-over both `.md` hosts stay; only the caption moves). The memo
  // also reads the run slot, so an older-row prepend that turns a head row
  // into a continuation row adds the landmark ONCE, to text that is already
  // mounted — a one-time insert, never a toggle. The render puts an inert
  // SIBLING before the existing PartView, never a wrapper: the `.md` host,
  // the stream engine and the caret are untouched.
  const proseLandmarkId = createMemo<string | null>(() => {
    const rowItems = items();
    const continuation = run().slot.index > 0;
    // The row's newest text part — the only one that may still be streaming.
    let newestTextId: string | null = null;
    for (const it of rowItems) if (it.kind === "part" && it.part.type === "text") newestTextId = it.part.id;
    let activityBefore = false;
    for (const it of rowItems) {
      if (it.kind === "activity") activityBefore = true;
      else if (it.part?.type === "text") {
        if (it.part.synthetic) continue;
        if (it.part.id !== newestTextId && !hasProse(it.part.text)) continue;
        return continuation || activityBefore ? it.part.id : null;
      }
    }
    return null;
  });
  // The row's first activity group hosts the run's in-flow control (single-row
  // runs); every later group is headless under the same control.
  const firstActivityKey = createMemo(() => {
    for (const it of items()) if (it.kind === "activity") return it.key;
    return null;
  });
  // Single-row runs count their own activity rows; a hoisted control reads the
  // run-level count ChatView computed.
  const localCount = createMemo(() =>
    items().reduce((n, it) => n + (it.kind === "activity" ? activityCount(it.parts) : 0), 0),
  );
  const headCount = () => (hoisted() ? run().count : localCount());
  // F-SHAPE-B UX safety net for S5: a COMPLETED assistant message with ZERO
  // resident renderable parts. This is the residual hydration window the S5
  // primary (daemon-side parts-serving) cannot fully close — the brief fetch
  // gap before parts arrive, OR a real fetch failure. Without this guard the
  // message head (role/model/time/cost) renders over an EMPTY .msg-parts: a
  // silent "completed, 0 parts" message. The predicate is shape-based and
  // independent of the Go-side mechanism:
  //   - assistant + time.completed  → the turn finished, so it SHOULD have parts
  //   - items().length === 0        → none are resident yet (or fetch failed)
  //   - no per-message model error  → model-level errors are already surfaced
  //                                  via .msg-error; don't double-indicate.
  // Excludes user messages (always resident) and in-flight assistant turns
  // (completed falsy → a live stream shows its own active affordances).
  const partless = () =>
    props.m.info.role === "assistant" &&
    !!props.m.info.time?.completed &&
    !messageError(props.m.info) &&
    items().length === 0;
  // Authored projection (docs/ai/chat-authored-projection.md). On a USER row a
  // text part flagged `synthetic` on the wire was injected by OpenCode, not
  // typed by the operator: it stays in the data (store, Inspect, export, fork)
  // but is not rendered. The projection is a SEPARATE memo feeding only the
  // render loop below — `items()` stays the unfiltered list, so the prose
  // landmark, the first-activity lookup, the run counts and the partless guard
  // above keep reading exactly what they read today. The role read is strict
  // and the flag read is truthy, like the landmark's own read.
  const visibleItems = createMemo(() =>
    props.m.info.role === "user"
      ? items().filter((it) => !(it.kind === "part" && it.part.type === "text" && it.part.synthetic))
      : items(),
  );
  // The marker replaces a user row whose flagged text was its only VISIBLE
  // content: a file chip, an activity member or any authored prose beside the
  // flagged part means no marker. The predicate is message-level and shared
  // with the navigator label (msgText.showsSyntheticMarker), so the dot and
  // the row always agree. It reads the parts ALONE, so the role gate is
  // applied here like the filter: an assistant or role-less row whose only
  // text is flagged renders that text and never the marker above it.
  const showSyntheticMarker = () =>
    props.m.info.role === "user" && showsSyntheticMarker(props.m);
  return (
    <>
      <Show when={partless()}>
        <div
          class="msg-partless"
          role="status"
          aria-live="polite"
          data-failed={props.failed() ? "true" : "false"}
        >
          <Show
            when={!props.failed()}
            fallback={<span class="msg-partless-glyph" aria-hidden="true">⚠</span>}
          >
            <Spinner size={12} />
          </Show>
          <span class="msg-partless-text">
            {props.failed() ? "Message failed to load" : "Loading message\u2026"}
          </span>
        </div>
      </Show>
      {/* The synthetic marker: inert text, the row's only content. No
          handlers, role, tabindex or title, and not aria-hidden — it IS what
          the row has to say. Clipped to one line by its module rule. */}
      <Show when={showSyntheticMarker()}>
        <div class={styles.syntheticMarker} data-synthetic-marker="">
          {syntheticLabel(props.m)}
        </div>
      </Show>
      <For each={visibleItems()}>
        {(it) =>
          it.kind === "activity" ? (
            <ActivityGroup
              parts={it.parts}
              settled={settled()}
              tailId={tailId()}
              open={run().open}
              onToggle={props.onToggleRun ?? (() => {})}
              showHead={!hoisted() && it.key === firstActivityKey()}
              count={headCount()}
              stepLabel={stepLabelFor()}
              stepTail={stepTailFor()}
            />
          ) : (
            <>
              {/* The prose landmark: an inert sibling immediately before the
                  row's landmark text part (never a wrapper). At most one per
                  row; nothing else about the part changes. */}
              <Show when={it.part?.type === "text" && it.part.id === proseLandmarkId()}>
                <div
                  class={styles.proseLandmark}
                  data-prose-landmark=""
                  aria-hidden="true"
                >Response</div>
              </Show>
              <PartView
                part={it.part}
                settled={settled()}
                tail={it.part.id === tailId()}
                stepLabel={isStepPart(it.part) ? stepLabelFor()(it.part) : undefined}
                stepTail={isStepPart(it.part) ? stepTailFor()(it.part) : undefined}
              />
            </>
          )
        }
      </For>
    </>
  );
}
