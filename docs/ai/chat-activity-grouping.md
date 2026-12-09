# Assistant-run grouping and Step chips

Durable guidance for the chat transcript's **assistant-run grouping** (one
Assistant block + one shared Activity disclosure for the assistant rows of one
logical turn), the **Step chips** (explicit token buckets + the row elapsed)
and the **prose landmark** (the `RESPONSE` caption that marks the step →
message transition).

- Code: `web/src/components/chat/assistantRun.ts` (pure policy — the ONLY
  run-membership authority and the ONLY Step-chip wording source, tooltip
  included),
  `chat/MessageParts.tsx` (+ `chat/MessageParts.module.css`, the prose
  landmark's one rule), `chat/MessageRow.tsx`, `Part.tsx`, `ChatView.tsx`.
- Tests: `web/tests/unit/assistantRun.test.ts` (pure policy),
  `web/tests/unit/ChatViewAssistantRun.test.tsx` (mounted DOM contract),
  `web/tests/e2e/assistant-run.spec.ts` (real browser: the shared toggle, and
  the tail's tooltip on a real hover),
  `web/tests/e2e/thinking-boundary.spec.ts` (real browser, nine tests: the
  Thinking block outline; the body's 320px bound — a block that fits, and one
  that overflows and is wheeled to its end and back; the same overflow
  scrolled by trusted touch drags, Chromium only; and the mount precondition —
  a Thinking block on a transcript the spec itself grows, and the named cause
  for a row with no reasoning part. Chromium runs all nine; Firefox runs the
  other eight through the narrow `firefox-thinking-boundary` project of
  `web/playwright.config.ts`).
- Fixture: `pkg/fixtures/opencode.go` — session `rungrp` (the grouping, the
  Step chips, the prose landmark); session `demo` for
  `thinking-boundary.spec.ts`: message `m6`, part `p10` (the outline, and the
  overflowing body), message `m2`, part `p2r` (a body that fits, and the
  Thinking block the spec mounts on a transcript it grows itself — its
  synthetic rows clone `m1` (its first text part) and `m2` (its text part
  only), and are spliced in after `m2` and before `m3`) and message `m4` (a
  row with no reasoning part — the named cause).
- Opt-in mock fixture: session `stephier`, behind the flag
  `VH_FIXTURE_STEP_HIERARCHY=1` (`pkg/fixtures/opencode.go`, pinned by
  `opencode_step_hierarchy_test.go`) — the ≥3-step multi-row, two-step-pair
  and step → prose shapes that `rungrp` lacks.

## Why

OpenCode stamps every assistant message with the REQUIRED message-level
`parentID` — the user message it answers — and splits ONE logical turn into
several assistant rows whenever the model continues after a tool round-trip
(e.g. a long `task` call returns and the model continues with Thinking + a
`compress` call in a NEW row). Before the grouping each row rendered its own
Assistant head, its own Activity group and its own Step chips, so one turn read
as two or more separate Assistant blocks.

The row split is upstream bookkeeping, not a user-facing boundary. The grouping
makes one logical turn read as one block **while preserving every underlying
message's identity**: nothing is merged, flattened, re-keyed or wrapped.

## The grouping rule (membership)

A **run** is a maximal sequence of CONTIGUOUS rows in one session's transcript
that all satisfy `isRunEligible(info)` and share the same `info.parentID`.

A row is run-eligible iff it is an assistant row carrying a non-empty string
`parentID` and nothing that makes it a boundary:

| Boundary (never merges across) | Why |
|---|---|
| a non-assistant row (user row between — queued input) | a new user row starts a new turn; the next assistant rows carry the new row's id as `parentID` |
| a `parentID` change | a different turn |
| `info.error` (covers the never-started refinement, which is error-based) | an error-bearing row is a terminal of its own |
| `info.summary === true` | a compaction summary row (agent/mode `compaction`) carries the SAME `parentID` as the loop rows around it and is still a boundary (F3 H1-ADV-1) |
| no `parentID` (legacy rows) | standalone |

Child sessions are separate transcripts (separate `messages[sessionID]` lists)
and are never flattened into a parent run.

Membership is purely positional and is recomputed on every list change — so
`message.removed`, revert, and an older-row prepend (Load older) all recompute
it. `computeRuns(messages)` is a pure function of the list: it reads only each
row's `info` (role / parentID / error / summary) and its `id`, never part
content, and keeps nothing between calls.

### The disclosure key

Each run carries the key of its disclosure state, and the key is derived from
the row ALONE (below, a *block* means a run — one contiguous sequence):

- `p:<parentID>` for an assistant row with a non-empty string `parentID`
  (run member or boundary row alike);
- `m:<message id>` otherwise — a standalone row without a `parentID` (legacy
  rows), and any non-assistant row.

Nothing else: no ordinal, no `#<n>` suffix, no memory, nothing minted or
carried. The key is never the run's first message id — that changes on an
older-row prepend and on a head removal, which would silently reset the
disclosure state.

**Why so simple — and what it costs.** The first three commit reviews of this
change blocked on ONE class of defect, three times over, in key schemes that
tried to give every *visible block* its own stable key:

- a positional `#<n>` ordinal re-keyed the resident run when an earlier
  same-parent segment loaded above a summary barrier (review 1);
- a key carried by member identity let a returning head row claim a key ahead
  of the run that stayed (review 2);
- a two-phase, resident-first resolution still let one resident span take a
  *returning* member's remembered key away from a different, unchanged
  resident span — `[a1,a2] → [a2] → [b,s1,a2] → [a1,b,s1,a2]` (review 3).

Every such scheme has to decide who owns a key when membership changes, and
every ordering rule has a trace that defeats it. So the key is not per visible
block but per **turn**: it is the `parentID`. A key that depends on one row's
own `info` cannot change for that row, so no membership churn — an older-row
prepend, a head removal, an evict + rehydrate, a split, a merge, a session
switch — can re-key a run, and none can re-expand a turn you collapsed.

The trade is deliberate and accepted (AGENTS.md: the simpler boundary;
deterministic over "smart"):

> Non-contiguous blocks of the SAME turn — split by a boundary row that carries
> the same `parentID` (a compaction summary, an error / never-started row) —
> share ONE disclosure state. Each block still renders its own control; toggling
> any of them moves every block of the turn.

That includes the boundary row itself when it is an assistant row carrying the
same `parentID` and has activity of its own (a summary row with tool or
reasoning parts): its in-flow control is one more handle on the turn's state.

What stays per block: the control's badge and the Step numbers — a block's
activity count and step base are computed from that block's own rows only
(`runFacts` in `ChatView` is keyed per block).

### The key cannot change — the pinned traces

`assistantRun.test.ts` (pure) asserts the key of every same-parent block before
AND after each pass, and `ChatViewAssistantRun.test.tsx` (mounted) asserts a
collapsed turn stays collapsed through each one. `a*` and `b` are assistant rows
of turn `u1`, `s1` a summary row of the same turn (a barrier), `u1` the user
row; each arrow is one recomputation:

| # | Trace | Pinned result |
|---|---|---|
| i | review 1 — `[a3,a4]` → `[u1,a1,s1,a3,a4]`: an older-row prepend loads an earlier same-parent segment above the summary barrier | every assistant row of the turn stays `p:u1`; both blocks read the ONE (collapsed) state |
| ii | review 2 — `[a1,a2]` → `[a2]` → `[a1,s1,a2]`: the head row leaves and returns behind a new barrier | `a2` is never re-keyed and stays collapsed; the returning block reads the same state |
| iii | review 3 — `[a1,a2]` → `[a2]` → `[b,s1,a2]` → `[a1,b,s1,a2]`: a returning row joins ANOTHER resident block above the barrier | the unchanged resident block keeps `p:u1` and its collapsed state; no key is stolen, none is minted |
| iv | head removal then return — `[a1,a2,a3]` → `[a2,a3]` → `[a1,a2,a3]`: no barrier | `p:u1` throughout, collapsed throughout |

Also pinned: evict + rehydrate (rows leave the list and return under their
original ids), a split (a barrier appears inside a block), a merge (the barrier
goes) and a mid-stream append all resolve to the one state; `computeRuns` is a
pure one-argument function; and the minted / carried-key machinery is DELETED,
not dormant. The mounted suite adds the session switch: a turn collapsed on
session A is still collapsed after a switch to session B (through B's cold-open
hold) and back to A. The mounted suite also pins: evict + re-add (the rows
leave the DOM and the turn returns as new objects, still collapsed); the WRITE
direction of a toggle on a held row during the cold open (it lands in the
owning session's state, never in the entering session's — even when both carry
one disclosure key); and that each block of a split turn restarts its Step
numbering at 1.

## What a run renders (design O3 — stable sibling rows)

```
ASSISTANT @build model time cost ⓘ [copy inspect fork]   ← ONE head (the head row)
⌄ Activity 4                                              ← ONE control
│ Step 1                                                  ┐
│ Thinking                                                │ head row's group
│ ● Agent Task search the codebase              4.6s      │
│ Step 1 · in 1.2k · out 340 · … · elapsed 5s             ┘
│ Step 2                                                  ┐
│ Thinking                                                │ continuation row's group
│ ● Compress compress                                 0.6s │ (no head chrome)
│ Step 2 · in 900 · out 120 · … · elapsed 1s             ┘
RESPONSE                                                   ← the prose landmark: once per row, right before the prose
Here is what I found …                                     ← the continuation row's prose
                                          [copy inspect fork] ← the continuation row's OWN actions
```

The finish line's `elapsed X` tail carries the tooltip `message elapsed` on
hover — the app's own tooltip (`data-tip`, `web/src/components/Tooltip.tsx`),
not a native `title`: the visible text stays `elapsed X` for every row shape,
and the scope word — one message, one row — lives only in that tooltip
(ARG-15).

The `Step` lines are **bookends, not boxes**: each renders as a borderless
caption in the same label column as `Thinking` and the tool names (see
"Presentation — Step bookends" under "The Activity group").


- Every message stays its own `.msg[data-mid]` row and a DIRECT child of
  `.chat-content` — no wrapper element, no synthetic/representative message.
  Row elements keep their reference across updates (the row-identity contract
  `ChatViewMessageRowIdentity.test.tsx` pins, byte-unchanged).
- A **continuation** row drops ONLY the redundant head chrome (role / agent /
  model / time / cost / perf + the head-hosted actions). Its parts, its own
  per-message actions and its inspect panel remain, in its own row. Rows carry
  `data-run-pos="standalone|head|continuation"`.
- Per-message actions (copy / inspect / fork) stay per message: in the
  `.msg-head` of a standalone or head row; INLINE at the end of a continuation
  row (right-aligned, same `.msg-actions` hover / touch affordance). On a
  fine pointer the inline bar is hover-revealed but still reserves its
  ~22px row — the one visible cost of keeping the actions per message.
- Navigation, completion stamping and read anchors keep original message ids /
  last-message semantics: the turn navigator counts USER turns, anchors are
  `[data-mid]` ids, nothing reads the head chrome.

### The Activity group

`groupParts(m)` (`chat/MessageParts.tsx`) folds consecutive
tool / reasoning / step-start / step-finish parts into one **activity** item.
A member stretch becomes an activity group iff it holds at least one tool OR
more than one reasoning part; otherwise every member renders inline (a lone
Thinking, lone Step chips) — identical to the pre-grouping shape for
tool/reasoning-only inputs. Keys stay compositions of part ids (the streaming
key-stability invariant `groupParts.test.ts` pins).

Consequences for the common row shapes (the last column is the prose
landmark — the rule is below the table):

| Row parts | Renders | Prose landmark |
|---|---|---|
| `step-start, reasoning, tool, step-finish` | ONE activity group (chips inside the shared disclosure) | — (no prose) |
| `step-start, reasoning, step-finish` (think, then answer) | all inline — unchanged | — (no prose) |
| `step-start, text, step-finish` (plain answer) | inline chips around the prose — unchanged | only on a continuation row |
| `step-start, text, tool, step-finish` | inline start chip → prose → ONE activity group (tool + finish chip inside) | only on a continuation row — no activity group precedes the prose, so a head or standalone row gets none |

Step chips are bookkeeping markers, not activity: the control's badge counts
tools + reasoning only.

**The prose landmark.** One logical turn often ends in several prose blocks,
and every row of a run carries its own Step chips, so the step → message
transition was easy to miss: a Step bookend and the prose under it read as one
more chip line. The row's **first** text part therefore gets a `RESPONSE`
caption (never "Final") when that text is the model's answer to activity
rather than the row's opening:

> landmark = the row is a continuation row (`run().slot.index > 0` — it exists
> only because the model continued after a tool round-trip), **or** an activity
> group precedes that text in the row.

- WHICH text part carries it: the row's first text part that is neither
  `synthetic` nor blank-and-superseded.
  - `synthetic` (`part.synthetic`, an optional boolean on the wire part —
    `refs/opencode/packages/schema/src/v1/session.ts:106`) is stepped over. In
    the pinned snapshot, opencode v1.18.14, every writer of that flag attaches
    it to a USER message (Read-tool file expansions, plan reminders, compaction
    continuations), so no writer there sets it on an assistant text part. The
    writer sites at v1.19.6 are unverified, so the skip is defensive — but the
    flag is fixed from the part's birth, so skipping it can never toggle.
  - BLANK (empty or whitespace-only) AND superseded — no longer the row's
    newest text part — is stepped over too. Upstream publishes a text part
    EMPTY and appends deltas to it
    (`refs/opencode/packages/opencode/src/session/processor.ts:486-510`),
    and only the newest open text part of a message ever receives a delta: a
    blank text part that a later one has superseded will stay blank for good.
    The row's NEWEST text part is never stepped over — it may be streaming —
    and gets the caption from birth, before its first token.
- At most one per row. `tool → text → tool → text` labels its first text
  alone — a known limit, pinned below.
- A second limit, kept on purpose: a row whose ONLY text part is blank keeps
  the caption. "Blank for good" is knowable only for a superseded part; the
  newest text part is labelled from birth and never re-judged — apart from the
  one-time hand-over the next bullet names, from a part that never filled to
  the next text part — so a row aborted before its first token settles with
  the caption over no prose at all (a settled blank text part renders no
  `.md`).
- On a head or standalone row these stay unlabelled: a plain answer
  (`step-start, text, step-finish`), a lone inline `Thinking` followed by
  text, and a row whose text opens the row. The same shapes on a
  CONTINUATION row are labelled — there the row exists only because the model
  continued after a tool round-trip.
- The caption is an inert **sibling** (`[data-prose-landmark]`, `aria-hidden`,
  no role, nothing focusable) rendered immediately before the existing
  `PartView` — never a wrapper: the `.md` host, the stream engine and the
  caret are untouched, and `groupParts` membership, keys and order are
  unchanged. Copy and inspect are not affected (nothing scrapes `.msg-parts` /
  `.md`).
- The decision looks **backward only**. What that buys: apart from the one-time
  hand-over from a part that never filled to the next text part (unit case
  [13]), an already-mounted caption and the `.md` it labels are never
  re-created or toggled by ordinary streaming appends — the landmark id never
  depends on what is appended AFTER the text, so a later tool (or a later
  text) leaves the caption and the `.md` node as they are. Appending can still
  bring the caption in ONCE: the first text part mounting on a tool-only row
  adds it (present from that part's birth), and a blank text part that never
  filled hands it over to the next text part, once, when that part is born —
  the exception named above: the caption leaves the blank for the answer, and
  both `.md` hosts stay. The rule is an iff, not a latch: it also reads the run
  slot, so an older-row prepend that turns a head row into a continuation row
  adds the landmark once to text that is already mounted, and a head removal
  that makes that row the head again takes it back — each a one-time change of
  the row's position, never a toggle under append.
- Look: the DOM text is `Response`; CSS uppercases it, so the caption READS
  `RESPONSE` — the docs print it that way. Uppercase, weight 600 and
  letter-spacing carry the caption, not colour, so it reads in the e-ink
  themes too: that holds by construction (type properties, plus the existing
  `--fg-dim` token, which the e-ink themes define as a grey) — no test
  renders the caption under an e-ink theme. `user-select: none` keeps the
  word out of a selection-copy of the answer — that holds by construction too:
  no test exercises a real selection across a rendered landmark. The rule
  lives in `web/src/components/chat/MessageParts.module.css`.

**Presentation — Step bookends.** A Step marker is a *bookend*, not a box.
Wherever it renders — inside the rail, or inline outside it — it is a
borderless caption: no border and no stretch (a `step-start` shrinks to its
content; a long finish line wraps to the column width and never truncates),
11px against the 13px tool names, the same colour token as before
(`--fg-dim`). The demotion is structural, not colour-only, so it holds in the
e-ink themes. Inside the rail, `Thinking`, every tool name and every Step
label share ONE column, 40px from the rail's content edge:

| Row | What sits before the label |
|---|---|
| tool head | 6px padding · 7px status slot · 7px gap · 13px icon · 7px gap |
| Thinking head | 20px inline start padding (it has no status slot) · 13px icon · 7px gap |
| Step marker | 6px padding · 14px margin · 13px glyph slot · 7px gap |

Outside the rail — a `Thinking` head or a Step marker that renders inline, not
in an Activity group — the same rules apply, so those labels share a column of
their own, the same 40px from their own left edge. That column sits 20px left
of the rail's (the rail's own indent, unchanged); before S2 the inline chip sat
35px left of it.

A running tool's 10px spinner keeps the settled 7px status slot (a negative
inline margin), so the column does not move while a tool runs. The rail itself
is unchanged (`.activity-rows` border-left), and so are chronology, `data-kind`,
the `title` (INV-7) and the label's wrap rules; patch / agent / compaction /
unknown markers keep the boxed chip. The rules live in
`web/src/components/Part.module.css`: the `[data-kind="step-start"]` /
`[data-kind="step-finish"]` rules and the `.tool-head.reasoning-head` padding.

**Presentation — Thinking block boundary.** A `Thinking` block is outlined
PER SIDE, not as one box, so the thinking reads as an aside set off from the
message:

- **Cap** — a 1px rule under the `Thinking` header, present only in the OPEN
  state. It is an absolutely positioned `::after` on the header, anchored
  `left: 20px; right: 0; bottom: 0`: it starts at the body's 20px inline edge
  (where the header's icon starts), ends flush with the header's right edge
  and sits flush on the header's bottom edge, so it lands on the body's
  sides. It is generated by the compound selector
  `.reasoning.open > .tool-head.reasoning-head` — ONE element carrying both
  classes, never a descendant step; do not let a line break split it. An
  absolutely positioned pseudo-element takes no flow space, so the header's
  box is identical open and collapsed (a real `border-bottom` would add 1px at
  every toggle, on top of the 0fr→1fr disclosure animation), and the shared
  `.tool-head` rule stays untouched: `position: relative` is set on this
  header only, only while open — the open header is the cap's containing
  block.
- **Sides** — `1px dashed var(--border)` on the left and the right.
- **Base** — `1px solid var(--border)`. The body has no top border: the cap
  is its top.

The label column is unchanged — the `Thinking` label stays in the tool label
column in every state (ARG-16 holds): the header keeps its 20px inline start
and the body keeps the same 20px, so the dashed left edge sits under the
icon, not under the label. The corners are square on purpose: a dashed border
on a radius paints uneven dashes, and the cap must meet the sides.

Where the rules live: the cap is in `web/src/components/Part.module.css`, with
the header. The body rule — sides, base, padding, the 20px inline start and
the 320px bound — stays a GLOBAL rule on `.reasoning-body` in
`web/src/styles/legacy/40-chat-stream.css`, intentionally NOT migrated to the
module (it is the GPU-hot scroll surface; see
`docs/ai/web-css-architecture.md` §8).

Size effect. The body is `box-sizing: border-box`, so its 320px `max-height`
includes the padding and the base border — they come out of the 320, not on
top of it. When the thinking overflows, the scrollport (`clientHeight`) is
319px (320 − the 1px base; there is no top border) and the visible text area
(the content box) is 309px high (319 − the 5px top and 5px bottom padding). A
classic, space-taking scrollbar narrows the content box's WIDTH; it never
changes these heights.

The clipping at the bound — adopted provisional design (decided 2026-12-09).
When the thinking overflows, the body clips natively: `overflow-y: auto`
ends the scrollport at the 320px bound, so the last visible line can be cut
mid-line. That is retained ON PURPOSE — an explicit decision, not an
oversight. Nothing softens the edge: no fade, gradient or mask (masks are
banned on this surface — ARG-11 and the AGENTS.md web-perf rules), and
`max-height` is not snapped to a line multiple (a line multiple cannot
guarantee clean edges across mixed Markdown and arbitrary scroll positions
anyway). What IS guaranteed: a body that fits is never forced to the bound —
it keeps its content height and does not scroll, and still gets the whole
outline; a body that overflows is exactly as tall as its `max-height`; and
its content stays scrollable to the last words (real input reaches the end
and comes back — a mouse wheel; on Chromium a touch drag as well). There is
NO clean-line guarantee at the edge, and none is claimed. The decision is
provisional: the cut line stays visible, and softening it would be a new
design with its own evidence to gather, not an oversight to fix.

How this is proven (committed tests, `thinking-boundary.spec.ts`). The scroll
claims run on both engines that select the spec. The mount every scenario
starts from is proven too, not assumed: the spec itself grows the transcript
— it answers the page's own session stream with a rebuilt burst carrying
extra text-only rows below a real Thinking block (spec-local network shaping;
nothing is written to the fixture or the store) — shows that block far above
the eager tail has no header at rest, and mounts it through the app's own
deferred mechanism; a second test shows a row without a reasoning part fails
the same mount with its named cause. Both run on both engines. Touch
reachability is the one Chromium-only case: Playwright offers no trusted
touch-drag route on Firefox, so that scenario is skipped there by name.

## One disclosure state per turn

- The state lives in `ChatView` (`runOpen`, keyed `<sessionID>|<key>`, with
  the key from "The disclosure key" above): one per assistant TURN, default
  expanded. A turn you collapsed stays collapsed across an older-row prepend,
  a head removal, a continuation appended mid-stream, revert → unrevert, and a
  session switch. Plain component state: no timers, dies with the view. An
  entry is stored only while its turn is collapsed (`assistantRun.toggleRunOpen`
  is the one writer; expanding removes the entry), so the record holds the
  currently-collapsed turns rather than one entry per toggled turn. It is never
  pruned by membership: a collapsed turn of a session that is off screen keeps
  its entry until the view dies — that entry is what a switch back restores.
- `<sessionID>` there is the session that OWNS the rows being rendered, not
  the session selected in the URL: while `ChatView` still holds the previous
  session's rows during a cold open, those rows keep reading their own
  session's state (pinned by the mounted session-switch test).
- `ActivityGroup` owns NO open state (`open` / `onToggle` are props). Every
  group of the turn — across rows, and across the blocks a boundary row split
  off — discloses together.
- WHERE the control renders — one per run:
  - single-row run: in-flow at the row's FIRST activity group — the same
    place the control had before this change. Every LATER group of the row is
    headless under the same one state: a row shaped tool → text → tool shows
    ONE control for the whole row and both stretches disclose together (the
    prose between them is not activity and stays put). That is a deliberate
    consequence of ONE state per turn (D2 / H3) — before this change each
    group of such a row had its own head and its own state. Pinned by
    `ChatViewAssistantRun.test.tsx` ("ONE row with several activity stretches");
  - multi-row run: HOISTED into the head row's chrome, between `.msg-head` and
    the Deferred body (`MessageRow` → `ActivityHead`), so it is reachable even
    when the head row's body is not mounted or the head row has no activity
    group of its own (F3 H3-ADV-2 / obligation e). Every group of the run is
    then headless (`.activity.headless`, no vertical margins — the rows read as
    one continuous list);
  - a turn split into several runs: each run gets its own control by the two
    rules above, and every one of them drives the turn's ONE state.
- Hooks for tests / inspection: `[data-activity-head]` (+ `aria-expanded`),
  `[data-activity]` on each group, `data-run-pos` on rows,
  `[data-prose-landmark]` on a labelled row's caption. CSS-module class
  names are hashed in the built SPA — do not select on them.

## Step chips — what the metrics mean

Step parts carry NO time upstream (`StepStartPart` / `StepFinishPart` have no
`time`), and `step-finish.tokens` is
`{total?, input, output, reasoning, cache: {read, write}}` (nested cache).
Message-level `tokens` is the LAST step's usage.

The chip wording comes ONLY from `stepChipLabel(part, ctx)`:

```
Step n                                            (step-start)
Step n · in 1.2k · out 340 · reasoning 56 · cache read 900k · cache write 48k · elapsed 5s   ← the tail's tooltip: `message elapsed`
                                 the tail alone is <span data-tip="message elapsed" title="">elapsed 5s</span>
```

- **Explicit buckets only**: `in` = `tokens.input`, `out` = `tokens.output`,
  `reasoning` = `tokens.reasoning`; cache read / cache write are labelled
  separately and never folded into the input bucket. Buckets > 0 only.
- **NEVER `total`**: it is the sum of the other buckets — a top-level sum
  double-counts it. (The pre-grouping label summed every numeric top-level
  field — `total` included, so input, output and reasoning were counted twice
  — and skipped the nested cache map entirely, a plain object coercing to
  `NaN` → `0`; it read `951,260 tok` for the fixture's row 1.)
- **No cross-step or per-run sums** — each chip reads only its own part.
- **Both cache shapes**: nested `tokens.cache.{read,write}` and flat
  `tokens.cache_read` / `cache_write` are recognised (nested wins).
- **Degraded input** (explicit fallback): a missing / non-object / all-zero /
  garbage `tokens` yields the bare `Step` (+ number when known); an unknown step
  number (an orphan `step-finish`: no `step-start` precedes it, or the step it
  would close was already closed — a repeated finish) is omitted.
  The label is ALWAYS non-empty (INV-7).
- **Step number**: run-wide — each `step-start` increments from the
  `step-start`s of the run's EARLIER rows; a `step-finish` takes the number of
  the step it closes.
- **Elapsed is ROW-level** (`info.time.created → info.time.completed`), rendered
  ONCE per row on the row's LAST step marker, never per step, with ONE visible
  wording for EVERY row shape (ARG-6): `elapsed X`. The figure is the
  message's — one assistant message, one row — never a single step's, so a row
  with several step pairs reads exactly like a row with one (the former `round
  elapsed X` prefix is retired). The scope word is the tail's TOOLTIP
  (ARG-15): the tail alone is wrapped in a span whose `data-tip` is
  `message elapsed` — the app's own tooltip (`web/src/components/Tooltip.tsx`),
  not a native `title`. That span's native `title` is present and EMPTY (the
  parent-title block): an element with no `title` of its own shows the nearest
  ancestor's, and the marker root keeps its own `title` (the whole label,
  INV-7), so without the block the marker's tooltip would show over the app's
  bubble whenever the tail is hovered. An in-flight row (not settled, no
  completion) reads `running`, tooltip `message running`; a settled row WITHOUT
  a completion (a mid-history orphan) or with a clock skew claims nothing. No
  live ticking. A row without any step marker carries no elapsed chip — the
  header keeps its own time / cost metrics.
- The chip label WRAPS (never truncates): the generic marker ellipsis hid the
  trailing elapsed / cache buckets in a real browser. The tail span is inline
  and carries no class, so the label breaks lines exactly where the plain
  text did.
- The HEADER is untouched and deliberately NOT unified with the chip's:
  `messageMeta.costLabel` keeps showing `$cost · (input+output) tok` per
  message, with no qualifier on the head line. Two vocabularies for two
  questions (per-message cost vs. per-step buckets). The chip's tooltip, not
  its text, scopes its own figure to the row — it adds no run total, and the
  header keeps reading as it did.

`fmtTok` is mirrored from `usage.ts` locally (the helper stays import-free);
`assistantRun.test.ts` pins the parity.

### `time.completed` has several writers — the elapsed helper is writer-agnostic

`rowElapsedTail` reports the stamp, whichever writer set it. When reading an
elapsed, know that a synthesized stamp is the SYNTHESIS time, not necessarily
the model's real end (for the last row of a session this can overstate by the
race window). Every writer class:

1. **OpenCode's own run lifecycle** (authoritative; opencode v1.18.14):
   `packages/opencode/src/session/prompt.ts:364` and `:396`
   (`assistantMessage.time.completed = Date.now()` — the loop's end / abort
   paths), `prompt.ts:533-536` (a shell tool's uninterruptible `finish`:
   stamp-if-missing), `prompt.ts:1203-1209`
   (`finalizeInterruptedAssistant`: stamp-if-missing on an AbortError-bearing
   row when a new prompt starts), and
   `packages/opencode/src/session/processor.ts:595` (tool-abort cleanup).
2. **Browser reducer `stampCompletionIfIdle`** —
   `web/src/sync/reducers.ts:81-92`: the cross-stream completion bridge. When a
   session's activity is idle and its LAST assistant message lacks
   `completed`, stamps `completed: Date.now()`. Called from the discrete
   `activity{state:idle}` path and the snapshot path (`reconcile.ts`).
3. **Browser abort path `markSessionIdle`** — `web/src/sync/actions.ts:705-717`:
   the `/vh/abort` path sets the session idle and stamps the last assistant
   message's `completed: Date.now()` if missing.
4. **Go interrupted sweep** — `pkg/state/interrupted_sweep.go:285-314`
   (`mergeInterruptedMarkerInfo`): an instance that died mid-turn gets
   `time.completed = <stored ms>` plus a synthetic `error`
   (`InterruptedTurnErrorName`) merged into the message body. The row is
   error-bearing, so it is a run boundary and renders standalone.

(`pkg/state/never_started.go:232` `mergeNeverStartedInfo` re-marshals a body
too but writes the error marker only — it is NOT a `time.completed` writer.)

The Go aggregator/store is otherwise a raw pass-through of upstream message
info bytes: `info.parentID` reaches the SPA with no Go or types change.

## Compatibility rules

- **Zero-pair rows** (no step markers): unchanged; no elapsed chip.
- **Unpaired `step-start`** (abort before `step-finish`, or a partial load):
  the chip still renders (inside the row's Activity group when the row has
  one) and IS the row's elapsed carrier.
- **Removal / revert**: membership recomputes; a continuation becomes the head
  and inherits the run's control. An un-reverted row returns under its original
  id and reads the turn's state again (its key is its `parentID`); a removed row
  that returns BEHIND a new barrier forms a run of its own that reads the same,
  shared state. No key is ever minted or handed to a different turn.
- **Compaction**: the summary row splits the run into separate blocks.
- **Queued user input**: the new user row ends the run; the next assistant rows
  carry the new `parentID`.
- **Child sessions** are never flattened.

## Invariants (each pinned by a named test)

| # | Invariant | Pinned by |
|---|---|---|
| ARG-1 | every message stays its own `.msg[data-mid]` direct child of `.chat-content`; no wrapper / synthetic message; row element refs stable | `ChatViewAssistantRun.test.tsx`; `ChatViewMessageRowIdentity.test.tsx` (byte-unchanged) |
| ARG-2 | ONE Assistant head + ONE control per run; both rows' groups present | `ChatViewAssistantRun.test.tsx`; `assistant-run.spec.ts` |
| ARG-3 | ONE disclosure state per TURN, keyed `p:<parentID>` (`m:<id>` only for a row without a parentID) — derived from the row alone, no ordinal / suffix / memory — so it survives an older-row prepend of ANY shape, a head removal, a mid-stream append, revert → unrevert, a removed row returning behind a new barrier, a split, a merge and a session switch; non-contiguous blocks of one turn share the state by design | `assistantRun.test.ts` (the four pinned traces, pure, on a local key model; one composite survival trace — evict + rehydrate, split, merge, a mid-stream append, a session switch — replayed through the production `toggleRunOpen` writer); `ChatViewAssistantRun.test.tsx` (collapsed stays collapsed: the same traces mounted, split / merge, session switch, evict + re-add, and the write direction of a toggle on a held row) |
| ARG-4 | the five membership barriers never merge | `assistantRun.test.ts`; `ChatViewAssistantRun.test.tsx` (must-not-merge) |
| ARG-5 | Step chip: explicit buckets, never `total`, no sums, nested + flat cache, degraded non-empty (INV-7; an orphan — leading or repeated — `step-finish` is numberless) | `assistantRun.test.ts`; `PartRenderContract.test.tsx`; `ChatViewAssistantRun.test.tsx` (a repeated finish, mounted) |
| ARG-6 | elapsed is row-level, once per row, on the last marker; ONE VISIBLE wording for every row shape — `elapsed X` settled, `running` in flight, whether the row holds one or several step pairs (no `round` variant); the scope word never enters the visible text; no ticking | `assistantRun.test.ts`; `ChatViewAssistantRun.test.tsx` (a row with several step pairs, completed and in flight) |
| ARG-7 | header `costLabel` untouched and not unified with the chip wording | `ChatViewAssistantRun.test.tsx` (`.msg-cost` pin); `assistant-run.spec.ts` |
| ARG-8 | the control stays reachable when the head row is Deferred or has no activity group | `ChatViewAssistantRun.test.tsx` (obligation e) |
| ARG-9 | per-message copy / inspect / fork and the inspect panel stay per row | `ChatViewAssistantRun.test.tsx`; `ChatViewCopyGestureEdge` / `ChatViewCopyHold` (byte-unchanged) |
| ARG-10 | `groupParts` keys stay part-id compositions (streaming stability) | `groupParts.test.ts` |
| ARG-11 | no `mask-image` / `backdrop-filter` / `contain` on the chat surface; CSS only in co-located modules | by inspection (`Part.module.css`, `chat/MessageRow.module.css`, `chat/MessageParts.module.css`); AGENTS.md web-perf rules |
| ARG-12 | Go stays a raw pass-through; the fixture seed is purely additive | `pkg/fixtures/opencode_run_grouping_test.go` |
| ARG-13 | the real shared toggle collapses / expands BOTH rows' activity (real browser outcome) | `assistant-run.spec.ts` (lane 6) |
| ARG-14 | ONE row with several activity stretches keeps ONE control for the whole row: every stretch discloses together, the prose between them stays visible and in place, the badge counts the whole row | `ChatViewAssistantRun.test.tsx` ("ONE row with several activity stretches"). Since S3a that row's prose carries the prose landmark (an activity group precedes it — ARG-17); the prose still stays visible and in place |
| ARG-15 | the elapsed tail's TOOLTIP: the tail is the only wrapped part of a Step chip — an inert, class-less `span` that carries the scope on the app's own tooltip carrier, `data-tip` (`web/src/components/Tooltip.tsx`; never a non-empty native `title`): `message elapsed` settled / `message running` in flight (`assistantRun.elapsedTailTitle`, its only source; never empty, never the visible text) — present ONLY on the row's elapsed carrier (which may be a `step-start`: an unpaired start in an in-flight row). PARENT-TITLE BLOCK: the tail's native `title` is present and empty (`title=""`), so the marker root's own non-empty `title` (the whole label, INV-7) does not show over the app's bubble when the tail is hovered; `data-kind` is unchanged. The block is asserted structurally only (a native tooltip is browser UI that no headless run can observe). The tail gets no class, no `tabindex` and no `aria-label`, so it has no keyboard-reachable tooltip and exposes nothing to a screen reader (pointer hover on a hover-capable device, or the `?` inspector on touch); no CSS targets the span | `assistantRun.test.ts` (`elapsedTailTitle`); `ChatViewAssistantRun.test.tsx` (the carrier's tail span, its `data-tip` and its empty `title`, settled and in flight; a `step-start` carrier; the non-carrier with no span; the tail following its label when the row settles); `assistant-run.spec.ts` (`expectTailTooltip` — the structure; `expectTailTipOnHover` — a real `hover()` shows the app's bubble, default desktop context) |
| ARG-16 | label columns align: inside an Activity group, `Thinking`, every tool name and every Step label start at the same x; a Step marker is a borderless caption (in the rail and inline) that shrinks to its content and wraps, never truncates; the rail is unchanged | `assistant-run.spec.ts`, and only for what it measures: `expectOneLabelColumn` — INSIDE an Activity group, the `left` of the Thinking label, the tool label and the Step labels agree within 1px (real layout, default desktop and 390px contexts; jsdom has no layout, so no unit test); `expectChipReadable` — a Step label is not clipped (a rail chip and the single-row inline finish chip). NOT automated — by inspection and the S2 BEFORE|AFTER frames only: the borderless caption, shrink-to-content, the inline column's position, and the unchanged rail |
| ARG-17 | prose landmark: at most ONE inert `[data-prose-landmark]` caption (DOM text `Response`, uppercased by CSS, `aria-hidden`, no role, nothing focusable) per row, a SIBLING immediately before the row's landmark text part — never a wrapper, the `.md` stays a direct child of `.msg-parts`; present iff the row is a continuation row (`slot.index > 0`) OR an activity group precedes that text; the landmark text part is the row's first text part that is neither `synthetic` nor blank-and-superseded, and the row's newest text part gets the caption from birth; backward-looking: an already-mounted caption and its `.md` host are never re-created or toggled by appends (the first text mounting on a tool-only row adds it once; a blank, superseded text part hands it over once); on a head or standalone row a plain answer, a lone inline Thinking and a row whose text opens the row stay unlabelled; an older-row prepend that turns a head row into a continuation row adds it once to already-mounted text, and a head removal takes it back | `ChatViewAssistantRun.test.tsx` ("prose landmark (S3a, ARG-17)", cases 1–15: the row shapes, the streaming keeps, the prepend / removal trace, synthetic skipped, born-empty labelled from birth, blank-then-answer, the newest-blank boundary). jsdom has no layout: the caption's LOOK is not unit-tested — it is the BEFORE|AFTER frames' to judge, and adoption is an operator decision; e-ink readability holds by construction, with no test |
| ARG-18 | Thinking block boundary: the cap is a `::after` on the `Thinking` header, generated only in the open state by `.reasoning.open > .tool-head.reasoning-head` — 1px, absolutely positioned at `left: 20px; right: 0; bottom: 0`: it starts at the body's 20px inline edge, ends flush with the header's right edge and sits flush on the header's bottom edge, so it lands on the body's edges; the open header is its containing block (`position: relative`, only while open); painted with `--border`; the body has no top border, `1px dashed` sides and a `1px solid` base, all painted with `--border`; the header's box and the `Thinking` label are IDENTICAL open and collapsed; collapsed, nothing of the body shows (before the first open, and behind the `revealed` latch after a re-collapse). The bound: a body that fits keeps its content height (shorter than its computed `max-height`, no overflow) and still gets the whole outline; a body that overflows is exactly as tall as its computed `max-height`, and real input — a mouse wheel, and on Chromium a touch drag — reaches its last words, leaves them and returns | `thinking-boundary.spec.ts` (lane 6: real clicks on the header; computed styles and geometry — the cap's `left`, `right`, `bottom`, thickness and paint, and the header's `position`, all in the open state; dark and light themes; the lane's 1280×720 and a 390×844 touch context; the bound's three scenarios on session `demo` — `m2` / `p2r` fits, `m6` / `p10` overflows and is wheeled to its end and back, and the same block scrolled by trusted touch drags). Nine tests. Every scenario mounts its block first through the app's own mechanism — its ROW is scrolled into the transcript viewport until the deferred parts mount (`Deferred.tsx`), in a bounded loop whose failure names the cause — and that loop is itself under test, on both engines. One scenario has the SPEC grow the transcript: it answers the page's own session stream with a rebuilt burst carrying extra text-only rows below `m2` (spec-local network shaping, nothing persisted), asserts the precondition first — more rows sit below the block than the eager tail mounts at boot, the block lies farther above the viewport than the deferred observer's margin reaches, and it has no header at rest — then mounts it through that loop. Another runs on the plain six-row session: it scrolls `m4`'s row into the transcript viewport and polls, bounded, for its parts to attach (its sibling mounts through `mountThinking` on a shaped transcript), then points the loop at that row — it has no reasoning part — and asserts the helper's named cause instead of a locator timeout. So the spec is proven on a grown transcript, not only on the six-row fixture. Touch reachability has its own scenario, in a phone touch context (`hasTouch`, no `isMobile`): trusted touch drags (CDP touch events) scroll the same overflowing block to its end, away from it and back. That scenario is Chromium only — Playwright 1.65.0 offers no trusted touch-drag route on Firefox (`newCDPSession` is refused there and `page.touchscreen` can only tap), so the scenario is skipped on Firefox by name. Chromium runs all nine; the narrow `firefox-thinking-boundary` project of `web/playwright.config.ts` runs the other eight. The receipts below were measured on the spec's six-test revision (before the touch scenario and the mount-precondition scenarios were added), 2026-12-09, Playwright 1.65.0, Chromium 158 / Firefox headless. (1) Targeted standard-config runs, seven per engine — `npx playwright test tests/e2e/thinking-boundary.spec.ts --project=chromium --workers=1 --retries=0`, and the same with `--project=firefox-thinking-boundary` — measured on `df9f7cc`, `20dcfc2` and `9bb7031` (docs-only commits between; same web tree) plus the spec and playwright-config changes they were taken for, in a tree that still carried another session's uncommitted theme-colour files (since committed as `8dddfe0`), four of the seven on an earlier revision of the spec that differed in comments only: 6 passed every time, 6.8–7.6 s on Chromium and 10.1–10.8 s on Firefox (the range the spec's budget comment quoted at that revision); Firefox `--repeat-each=5` → 30 passed (51.9 s, 51.1 s). (2) Clean-tree re-validation on `8dddfe0` + the three files of that change, `web/` otherwise clean, the same fixtureserver binary (cache key `5f7d8857154b` in every run named here): `npm --prefix web run typecheck` passed; `npm --prefix web run test:unit` → 294 files, 4123 passed, 1 skipped (13.6 s); the spec re-run once per engine → 6 passed in 7.6 s (Chromium) and 10.3 s (Firefox). (3) Full ordinary lane, `npm --prefix web run test:e2e` — NOT re-run on the clean tree (the delta since is comment and doc text only): 483 passed, 30 skipped, 0 failed, 0 flaky in 14.2 min, measured on `9bb7031` + the same spec/config changes, with that same working-tree SPA. Red signal (Chromium only — Firefox: not mutated): a page-level override of the cap's `right` (`40px`), of the cap's `bottom` (`8px`) or of the header's `position` (`static`) turned all six tests red, each at its own new assertion. jsdom has no layout, computes no pseudo-element and has no scrollport, so there is no unit test |

## Performance notes

- `computeRuns` re-runs only on list / `info` changes. Run-level facts for
  multi-row runs (`runFacts` in `ChatView`: has-activity, activity count,
  step base — per contiguous block) visit every slot of the list but walk
  parts for the multi-row runs ONLY, so those are the only rows whose parts
  the memo tracks: a streaming part-add in a single-row run does not re-run
  it, and in a multi-row run it costs one pass over the slots plus that parts
  walk. Single-row runs compute their control count inside their own
  `MessageParts`.
- There is no key memory: `computeRuns` keeps nothing between calls, so a
  recomputation is linear in the list and allocates only the slot list.
- The control sits outside `Deferred` when hoisted — it is cheap static chrome.
- New CSS is layout-only (margins, text wrapping). Step chips wrap rather than
  truncate; the Step bookends and the one label column add layout properties
  only (border width, padding, gap, margin, font size, `align-self`) — no new
  tokens, shadows or motion. No mask / backdrop-filter / contain /
  content-visibility.
- The prose landmark is one static text node per labelled row, and an
  unlabelled row gains no node at all (the conditional renders nothing). The
  landmark memo is O(items of the row) and re-evaluates when `items()` or the
  run slot changes — never per token: it reads a text part's text only for a
  part that is no longer the row's newest text part (final text, never
  streamed again), never the streaming part's. Its one rule
  (`chat/MessageParts.module.css`) is layout, type and selection only: margin,
  font size, weight, letter-spacing, text transform, `user-select` and an
  existing token.
- The Thinking block boundary is plain border + padding on the body and ONE
  static, absolutely positioned pseudo-element on the header: no new tokens,
  shadows, filters or motion, and nothing here animates. Same ban as above —
  no mask / backdrop-filter / contain / content-visibility.

## Not in scope (deliberate)

- No live ticking duration on in-flight steps (the chip says `running`).
- No change to the header token basis, and no unification with the chip's.
- No cross-step or per-run token totals.
- No Go aggregator / store change.
- No second landmark in a multi-prose row: `tool → text → tool → text` labels
  one text part alone — the first that can carry the caption (the known limit
  under "The prose landmark").
