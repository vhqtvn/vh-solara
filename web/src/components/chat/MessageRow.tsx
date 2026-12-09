// MessageRow — extracted from ChatView.tsx (the ~150-LOC `<For>` row callback
// at the former ~1588-1739).
//
// Renders ONE message row: the `.msg[data-mid]` wrapper element, its head
// (role / agent / model / time / cost / perf badges + copy/inspect/fork/retry
// actions), the deferred `<MessageParts>` body, and the inline error/inspect
// panels. Extracted behavior-preserving — no wrapper, no cloning, no keyed
// remount.
//
// ASSISTANT-RUN GROUPING (design O3 — docs/ai/chat-activity-grouping.md): an
// assistant row that is a CONTINUATION of a run (contiguous same-parentID
// rows) drops only its redundant head chrome — its message, its parts, its own
// per-message actions and its inspect panel all remain, in their own
// `.msg[data-mid]` row. The run's single Activity control is rendered by the
// HEAD row of a multi-row run, hoisted HERE between the head chrome and the
// Deferred body (outside Deferred), so it stays reachable even when the head
// row's body is not mounted or carries no activity group (obligation e).
//
// HARD INVARIANTS (pinned by web/tests/unit/ChatView{CopyGestureEdge,
// MessageRowIdentity,DeferredRow}.test.tsx via the mounted ChatView):
//   - Returns the `.msg[data-mid]` element DIRECTLY — NO wrapper div, NO
//     fragment, NO keyed wrapper. `<For>` (still in ChatView) inserts this
//     element as a direct child of `.chat-content`; scroll/read/nav logic and
//     the row-DOM-identity tests rely on that parent->child contract.
//   - The message object passes BY REFERENCE and is read LIVE (`props.message`
//     is a reactive proxy; never destructured/snapshotted). Updates that keep
//     `byId[id]` referentially stable must NOT remount the row.
//   - The per-row copy-hold `let`s (MsgActions below) are initialized ONCE per
//     MsgActions instance — one per row at mount, mirroring the former `<For>`
//     closure — see the SolidJS no-rerender note there.
//   - Deferred's IntersectionObserver is the ONLY observer here, rooted at
//     `props.scrollRoot` (the scrollEl forwarded from ChatView).
import { type Accessor, Show, createMemo } from "solid-js";
import type { MessageView } from "../../types";
import { MessageParts } from "./MessageParts";
import { Deferred } from "../Deferred";
import Icon from "../Icon";
import RelTime from "../RelTime";
import { ActivityHead } from "../Part";
import { agentLabel, costLabel, messageError, modelLabel, neverStartedNotice, roleLabel } from "./messageMeta";
import { isMultiRow, type RunView } from "./assistantRun";
import { classifyHold, shouldSkipAfterContextmenu } from "../../lib/copyHold";
import { hasAuthoredText } from "../../lib/msgText";
import { fmtTurnStats, turnStats } from "../../usage";
import styles from "./MessageRow.module.css";

// Eager-mount the last N message rows (the tail you see on open + where new
// messages and the live stream land), so scroll-to-bottom and streaming stay
// correct; older rows mount lazily as they near the viewport (see Deferred).
const EAGER_TAIL = 30;

export interface MessageRowProps {
  // The current message/store object (live, not snapshot) — read reactively.
  message: MessageView;
  // Reactive `<For>` index accessor.
  index: Accessor<number>;
  // messages().length — drives the eager-tail threshold + isLastMessage.
  messageCount: Accessor<number>;
  // scrollEl for the Deferred IntersectionObserver root.
  scrollRoot: Accessor<HTMLElement | undefined>;
  messageFailed: Accessor<boolean>;
  // inspectId() === message.id (computed in ChatView).
  inspected: Accessor<boolean>;
  // Each callback closes over the current message in ChatView
  // (e.g. onFork={() => fork(m.id)}); MessageRow invokes them verbatim.
  onToggleInspect: () => void;
  onCopyText: () => void;
  onCopyWithThinking: () => void;
  onFork: () => void;
  onRetry: () => void;
  inspectText: () => string;
  // The assistant run this row belongs to + the run's ONE disclosure state
  // (assistantRun.RunView — computed in ChatView; the state is keyed by the
  // turn's parentID, so every block of one turn discloses together).
  run: Accessor<RunView>;
  onToggleRun: () => void;
}

// The agent label in a message head — plain @name. The COLORED per-agent badge
// (agentStyles) lives on the session-list rows, not here (deliberately keeping
// the transcript quiet).
function MsgAgent(props: { info: any }) {
  const name = () => agentLabel(props.info);
  return (
    <Show when={name()}>
      <span class="msg-agent" data-tip={`Agent: ${name()}`}>@{name()}</span>
    </Show>
  );
}

// Per-turn performance (tok/s · TTFT) for a SETTLED assistant turn, behind a
// hover ⓘ icon so the footer stays clean. Memoized — turnStats only walks parts
// for a completed assistant message (gated at the call site on role+completed),
// so it never runs for in-flight turns and never touches the streaming hot loop.
// The hover surface is a plain delegated `data-tip` tooltip (static text), so it
// is cheap to render and free of the GPU-punishing patterns called out for the
// chat surface.
function MsgPerf(props: { m: MessageView }) {
  const tip = createMemo(() => {
    const s = turnStats(props.m);
    return s ? fmtTurnStats(s) : "";
  });
  return (
    <Show when={tip()}>
      <span class="msg-perf" data-tip={tip()} tabindex="0" aria-label="Turn performance">
        <Icon name="info" size={12} />
      </span>
    </Show>
  );
}

// Per-message actions: copy (tap / hold / right-click), inspect, fork, and
// retry on user rows. ONE instance per message row — in the `.msg-head` of a
// standalone / head row, or inline after the parts of a continuation row
// (`inline`). The DOM (`div.msg-actions > button.msg-copy …`) is identical in
// both placements, so the copy-gesture contract is unchanged.
// On a USER row Copy and Retry are offered only while the row has authored
// text (`canCopy` / `canRetry`, both fed by msgText.hasAuthoredText).
//
// SolidJS no-rerender note: SolidJS is NOT React — this component function
// runs ONCE per row at mount, so the gesture `let`s persist for the row's
// lifetime (the instance survives session switches via the non-keyed
// <Show when={selectedId()}> at App.tsx:367), exactly like the former per-row
// closure in ChatView's `<For>` callback.
function MsgActions(props: {
  role: string;
  inline?: boolean;
  // Authored projection (docs/ai/chat-authored-projection.md): when set, Retry
  // renders only while this returns true. The head row passes
  // hasAuthoredText(message): a user row with no authored text has nothing to
  // re-send (sendText's admission guard already refused the empty send), so
  // the button is not shown. Unset → the pre-projection predicate (any user row).
  canRetry?: () => boolean;
  // The same gate for Copy. The head row passes the same predicate
  // (hasAuthoredText): a user row with no authored text has nothing to copy —
  // createMessageActions already refuses the empty clipboard write — so the
  // button is not offered rather than left enabled and silently inert. Unlike
  // Retry the gate is ROLE-SCOPED here, because Copy exists on every role: it
  // applies to user rows only, and every other row renders Copy exactly as
  // before, text or not (assistant rows are unchanged).
  // Unset → always shown.
  canCopy?: () => boolean;
  onCopyText: () => void;
  onCopyWithThinking: () => void;
  onToggleInspect: () => void;
  onFork: () => void;
  onRetry: () => void;
}) {
  // Per-message hold state for the Copy button: a long-press
  // (>=HOLD_THRESHOLD_MS) copies thinking, a tap copies text-only,
  // right-click copies thinking. State is per-row (captured in this
  // MsgActions instance) so two messages' gestures can't race a shared
  // timestamp; only one button is pressed at a time anyway.
  // thinkingJustCopied dedupes the Android-Chrome touch
  // double-fire (contextmenu then a synthesized click) — see
  // shouldSkipAfterContextmenu in ../../lib/copyHold.
  //
  // Without an explicit reset, a single pointer gesture (copyDownAt set
  // to a real timestamp T) would leave the closure stale, and a LATER
  // keyboard activation of the same focused Copy button would classify
  // as "hold" → wrong branch (thinking-or-skip instead of text-only). We
  // close this edge two ways: (1) onBlur resets copyDownAt (and
  // thinkingJustCopied, defensively) to their initial values when focus
  // leaves the button (focus leaving = gesture context ended;
  // pointer→click→blur ordering means the click already ran with the
  // correct timestamp, so blur-side reset does not break pointer-hold
  // detection); and (2) the click handler resets copyDownAt to 0 AFTER
  // classifyHold consumed it, closing the narrow residual "pointer-press
  // then immediate Enter on the same focused button without focus moving
  // away" hole. Note: when copyDownAt===0, classifyHold returns "tap",
  // and shouldSkipAfterContextmenu is short-circuited because it
  // requires cls==="hold" — so a lingering stale thinkingJustCopied=true
  // cannot suppress a keyboard tap; resetting it anyway is harmless and
  // keeps state clean.
  let copyDownAt = 0;
  let thinkingJustCopied = false;
  // The Copy label follows the role. On a USER row every Copy path — tap,
  // hold, right-click — writes the same authored text
  // (createMessageActions.copyMessage / copyMessageWithThinking), so the
  // gesture hint would promise reasoning the button never copies. Every
  // other row keeps the hint: there a tap copies the text and a hold or a
  // right-click includes the reasoning.
  const copyTip = () => (props.role === "user" ? "Copy message" : "Copy · hold or right-click for thinking");
  const copyLabel = () =>
    props.role === "user" ? "Copy message" : "Copy message text; hold or right-click to include reasoning";
  return (
    <div class="msg-actions" classList={{ [styles.contActions]: !!props.inline }}>
      <Show when={props.role !== "user" || (props.canCopy?.() ?? true)}>
        <button
          type="button"
          class="msg-copy"
          data-tip={copyTip()}
          aria-label={copyLabel()}
          onPointerDown={() => {
            // Fresh gesture: record the press time (mouse-hold and
            // touch-hold unified via Pointer Events, same reasoning
            // as the paste button) and clear the contextmenu-dedupe
            // flag for a new cycle.
            copyDownAt = Date.now();
            thinkingJustCopied = false;
          }}
          onClick={() => {
            const cls = classifyHold(copyDownAt, Date.now());
            // Reset AFTER classifyHold consumed the value — closes
            // the narrow residual "pointer-press then immediate
            // Enter on the same focused button without focus
            // moving away" hole (see the SolidJS no-rerender note
            // above). Safe because classifyHold already read the
            // value; the next pointerdown of a fresh gesture will
            // set it again.
            copyDownAt = 0;
            if (cls === "hold") {
              // Android-Chrome touch long-press synthesizes a click
              // AFTER the contextmenu that already copied thinking;
              // skip the duplicate. Mouse-hold and iOS (no touch
              // contextmenu) copy thinking here.
              if (shouldSkipAfterContextmenu(thinkingJustCopied, cls)) {
                thinkingJustCopied = false;
                return;
              }
              props.onCopyWithThinking();
            } else {
              props.onCopyText();
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            // Flag that thinking was already copied so the
            // synthesized click in the same touch long-press
            // gesture is deduped (deterministic: contextmenu is
            // guaranteed to precede the click).
            thinkingJustCopied = true;
            props.onCopyWithThinking();
          }}
          onBlur={() => {
            // Focus leaving the button = gesture context ended.
            // Return the per-row closure to its initial state so
            // the NEXT keyboard activation (Enter/Space on this
            // focused Copy button) classifies as "tap" (text-only)
            // instead of misclassifying from a stale pointer
            // timestamp. See the SolidJS no-rerender note above
            // the per-row classifier. Resetting copyDownAt alone
            // is sufficient for keyboard parity (a downAt===0
            // classifyHold result is "tap", which bypasses
            // shouldSkipAfterContextmenu entirely); we reset
            // thinkingJustCopied too for cleanliness/symmetry.
            copyDownAt = 0;
            thinkingJustCopied = false;
          }}
        >
          <Icon name="copy" size={14} />
        </button>
      </Show>
      <button type="button" data-tip="Inspect" aria-label="Inspect" onClick={() => props.onToggleInspect()}>
        <Icon name="info" size={14} />
      </button>
      <button type="button" data-tip="Fork from here" aria-label="Fork" onClick={() => props.onFork()}>
        <Icon name="fork" size={14} />
      </button>
      <Show when={props.role === "user" && (props.canRetry?.() ?? true)}>
        <button type="button" data-tip="Retry" aria-label="Retry" onClick={() => props.onRetry()}>
          <Icon name="retry" size={14} />
        </button>
      </Show>
    </div>
  );
}

export function MessageRow(props: MessageRowProps) {
  const slot = () => props.run().slot;
  const isContinuation = () => slot().position === "continuation";
  const multi = () => isMultiRow(slot());
  // The run's single control is hoisted into THIS row's chrome only for the
  // head of a multi-row run whose run has at least one activity group.
  const hostsControl = () => multi() && slot().position === "head" && props.run().hasActivity;
  // Block rhythm: a multi-row run reads as one block — every row but the
  // run's last drops its bottom margin.
  const runClass = createMemo(() => {
    if (!multi() || slot().index >= slot().size - 1) return {} as Record<string, boolean>;
    return { [slot().index === 0 ? styles.runHead : styles.runMid]: true };
  });
  const isUser = () => props.message.info.role === "user";
  return (
    <div
      class="msg"
      data-mid={props.message.id}
      data-run-pos={slot().position}
      classList={{ user: isUser(), assistant: props.message.info.role === "assistant", ...runClass() }}
    >
      {/* A continuation row drops ONLY the redundant head chrome (role / agent /
          model / time / cost / perf + the head-hosted actions). Its own
          per-message actions render inline after its parts (below). */}
      <Show when={!isContinuation()}>
        <div class="msg-head">
          <span class="msg-role">{roleLabel(props.message.info.role)}</span>
          <MsgAgent info={props.message.info} />
          <Show when={modelLabel(props.message.info)}>
            <span class="msg-model" data-tip={modelLabel(props.message.info)}>{modelLabel(props.message.info)}</span>
          </Show>
          <RelTime class="msg-time" mode="ago" ms={props.message.info.time?.created} />
          <Show when={costLabel(props.message.info)}>
            <span class="msg-cost">{costLabel(props.message.info)}</span>
          </Show>
          <Show when={props.message.info.role === "assistant" && props.message.info.time?.completed}>
            <MsgPerf m={props.message} />
          </Show>
          <MsgActions
            role={props.message.info.role}
            canRetry={() => hasAuthoredText(props.message)}
            canCopy={() => hasAuthoredText(props.message)}
            onCopyText={props.onCopyText}
            onCopyWithThinking={props.onCopyWithThinking}
            onToggleInspect={props.onToggleInspect}
            onFork={props.onFork}
            onRetry={props.onRetry}
          />
        </div>
      </Show>
      {/* The run's single control, hoisted OUTSIDE Deferred: reachable before
          the head row's body mounts and when the head row has no activity
          group of its own (obligation e). */}
      <Show when={hostsControl()}>
        <ActivityHead hoisted open={props.run().open} onToggle={props.onToggleRun} count={props.run().count} />
      </Show>
      <Deferred
        class="msg-parts"
        eager={props.index() >= props.messageCount() - EAGER_TAIL}
        root={props.scrollRoot}
        minHeight={48}
      >
        <MessageParts
          m={props.message}
          isLastMessage={() => props.index() === props.messageCount() - 1}
          failed={props.messageFailed}
          run={props.run}
          onToggleRun={props.onToggleRun}
        />
      </Deferred>
      {/* Either/or: the never-started notice (quiet, distinct vocabulary) wins
          over the generic error box — never both boxes on one row. */}
      <Show
        when={neverStartedNotice(props.message.info)}
        fallback={
          <Show when={messageError(props.message.info)}>
            <div class="msg-error">⚠ {messageError(props.message.info)}</div>
          </Show>
        }
      >
        <div class="msg-never" title="OpenCode aborted this turn before it started — not your stop.">
          {neverStartedNotice(props.message.info)}
        </div>
      </Show>
      {/* A continuation row's own per-message actions, inline at the end of
          its round (right-aligned; same hover / touch affordance).
          Invariant: a continuation row is always an ASSISTANT row
          (assistantRun.isRunEligible), so neither gate accessor is needed
          here — both Copy and Retry's are user-row scoped. */}
      <Show when={isContinuation()}>
        <MsgActions
          role={props.message.info.role}
          inline
          onCopyText={props.onCopyText}
          onCopyWithThinking={props.onCopyWithThinking}
          onToggleInspect={props.onToggleInspect}
          onFork={props.onFork}
          onRetry={props.onRetry}
        />
      </Show>
      <Show when={props.inspected()}>
        <pre class="msg-inspect">{props.inspectText()}</pre>
      </Show>
    </div>
  );
}
