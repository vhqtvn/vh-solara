# Authored projection for user rows

Durable guidance for the chat transcript's **authored projection**: on a user
row vh-solara shows the operator's authored text only. A text part flagged
`synthetic` on the wire was injected by OpenCode and is not rendered as
message text, copied or re-sent. A row left with nothing visible shows one
inert one-line marker. The flagged text is not kept off the screen entirely:
that marker, and the navigator dot of a turn that shows it, carry a CLIPPED
PREVIEW of it (first non-blank line, cut at 120 characters).

- Code: `web/src/lib/msgText.ts` (the authored-projection helpers and the one
  marker wording constant), `web/src/types.ts` (`Part.synthetic`),
  `chat/MessageParts.tsx` + `chat/MessageParts.module.css` (the row render and
  the marker's one rule), `chat/createNavigator.ts` (the dot label),
  `chat/createMessageActions.ts` (Copy / Retry payloads),
  `chat/MessageRow.tsx` (the Copy / Retry affordances and the Copy label).
- Tests: `web/tests/unit/msgText.test.ts` (pure helpers),
  `createMessageActionsText.test.ts` (payloads),
  `ChatViewAuthoredProjection.test.tsx` (mounted row contract),
  `ChatViewNavigator.test.tsx` (dot labels, through the real ChatView), and
  the seed-gated `web/tests/e2e/authored-projection.spec.ts` (real layout:
  the one-line clip at 390 px, the dot in a real navigator).
- Opt-in mock fixture: session `synthuser`, behind the flag
  `VH_FIXTURE_SYNTHETIC_USER=1` (`pkg/fixtures/opencode.go`, pinned by
  `opencode_synthetic_user_test.go`). The default fixture output is unchanged
  with the flag off.
- No Go production code, reducer, store or server route is involved: Go
  passes the flag through untouched, exactly as before.

## Why

OpenCode writes text into USER messages that the operator never typed: a
Read-tool file expansion attached to the prompt, a plan or task reminder, the
"continue" nudge after a compaction. Each of those parts carries
`synthetic: true`. Rendered as ordinary user text they read as things the
operator said — an instruction-looking paragraph inside their own bubble, or a
whole turn ("Continue if you have next steps…") that they did not write.

The data is correct and must stay as it is: Inspect, export and fork all read
the real message, and the flag is a property of the part, fixed at its birth.
The change is a projection in the SPA only.

## The rule

All four parts read the role strictly (`info.role === "user"`) and the flag
truthily (`part.synthetic`), the same read the prose landmark already makes.
Anything else — every assistant row, a message whose role is not yet known —
takes the pre-projection path byte-for-byte.

### Render

On a user row, a `text` part with a truthy `synthetic` flag is not rendered.
Everything else keeps its place and its order: the authored text, a file
chip, an activity group.

The filter is a separate memo (`visibleItems` in `MessageParts.tsx`) that
feeds only the render loop. The unfiltered `items()` memo stays what it was,
so the prose landmark, the first-activity lookup, the run counts and the
partless guard keep reading the full list.

### Marker

A user row shows the marker iff `showsSyntheticMarker(m)` in
`web/src/lib/msgText.ts`. Like the filter, the marker is role-gated in the
row render (`info.role === "user" && showsSyntheticMarker(m)`) because the
predicate reads the parts alone, so no assistant or role-less row mounts it:

- the message carries at least one flagged text part, **and**
- nothing else on the row is visible — no non-text part (a file chip, an
  activity member) and no unflagged text with prose.

A whitespace-only authored text beside the flagged part therefore still shows
the marker; a file chip beside it does not (the chip is the row's content).
Ids missing from `parts` are skipped, as `groupParts` does.

The marker is one `<div data-synthetic-marker>` inside the row's `.msg-parts`
body — the `.msg[data-mid]` element is still the row. It is inert text: no
handlers, `role`, `tabindex` or `title`, and not `aria-hidden`, because it is
the row's only content. Its text is `syntheticLabel(m)`:
`SYNTHETIC_MARKER_PREFIX · <preview>`, where the preview is the first
non-blank line across the flagged text parts, whitespace-collapsed and cut at
120 characters with an ellipsis; the bare prefix when every flagged text is
blank.

`SYNTHETIC_MARKER_PREFIX` (`web/src/lib/msgText.ts`) is the ONE place the
wording is spelled. It ships "Not typed by you": the operator's decision of
2026-12-09, taken on a weighted rubric that placed it narrowly ahead of
"Added by OpenCode". "Auto-injected message" was built first and set aside
for its cost at phone width. The wording is still a one-constant change: the
unit tests import the constant and never repeat the literal, and the seed-gated
e2e spec (`web/tests/e2e/authored-projection.spec.ts`) does not spell it
either — it asserts that the navigator dot carries the same text as the row's
marker.

The marker's module rule (`.syntheticMarker`) is a dim single line clipped
with an ellipsis, not selectable. It is layout, type and selection properties
only — no `mask-image`, `backdrop-filter`, `contain` or `content-visibility`
(AGENTS.md web-perf rules, ARG-11).

### Label

The navigator dot for a user turn is `firstAuthoredText(m)`: the legacy label
transform (the first text part, whitespace-collapsed, trimmed, cut at 140)
applied to the first UNFLAGGED text part. A turn that shows the marker is
labelled with the marker text instead, so the dot and the row always agree —
both read the same `showsSyntheticMarker` predicate. Any other turn without
authored text keeps "(message)". The dot COUNT is unchanged: `userTurns` is
still the plain role filter.

### Actions

On a user row, tap-Copy, hold/right-click Copy and Retry all use
`msgTextAuthored(m)` — the text parts that are not flagged, in order.

- **Copy is offered only on user rows that have authored text** (settled
  2026-12-09). `MsgActions.canCopy` is fed by `hasAuthoredText(m)`, the same
  predicate as the Retry gate. A marker row, and equally a file-only, part-less
  or blank user row, has no Copy button; it used to stay enabled and silently
  write nothing. The gate is role-scoped: every other row always renders Copy,
  including an assistant row that has not produced text yet.
- **The Copy label on a user row is "Copy message"** (tooltip and
  `aria-label`; settled 2026-12-09). It used to promise "hold or right-click
  for thinking", which a user-row Copy never does: all three gestures write
  the same authored text. Assistant rows keep the gesture hint, which is
  accurate there (a tap copies the text; a hold or right-click includes the
  reasoning).
- A user row with no authored text issues **no** clipboard write even when an
  action reaches it some other way (`createMessageActions.writeCopy`). The
  pre-projection call would have written an empty string over the clipboard.
- Retry renders only while `hasAuthoredText(m)` is true (`MsgActions.canRetry`,
  passed by the head row). A file-only, part-less or blank user row loses a
  button that could only re-send an empty prompt, which `sendText`'s admission
  guard already refused (`createSend.resendText` has no guard of its own; it
  resolves the agent and delegates to `sendText`).
- Inspect is unchanged: it prints every part, the flagged one with its flag.
- Export (`web/src/export.ts`), the session-title suggestion
  (`web/src/sessionTitle.ts`) and fork are unchanged and still read flagged
  text.

## Invariants kept

Shared with the assistant-run grouping (`docs/ai/chat-activity-grouping.md`,
"Invariants"):

| # | Invariant | How it holds |
|---|---|---|
| ARG-1 | every message stays its own `.msg[data-mid]` direct child of `.chat-content`; row element refs stable | the marker renders inside the existing row body; no row is added, merged or wrapped, and an in-place part update keeps the row (`ChatViewAuthoredProjection.test.tsx`) |
| ARG-9 | per-message copy / inspect / fork and the inspect panel stay per row | one `MsgActions` per row, as before. Pinned by `ChatViewAuthoredProjection.test.tsx`: Copy is offered exactly on user rows with authored text and on assistant rows with or without text; Retry exactly on user rows with authored text; Inspect stays on the row and its panel opens inside it (the mixed row). Fork-per-row is not pinned by the authored-projection tests. The cluster is not untouched: on user rows Copy and Retry are now gated |
| ARG-10 | `groupParts` keys stay part-id compositions | `groupParts` and the keyed `items()` memo are byte-unchanged; the filter is a second memo over their result |
| ARG-11 | no `mask-image` / `backdrop-filter` / `contain` on the chat surface; CSS only in co-located modules | one new rule in `chat/MessageParts.module.css`, none of those properties |
| ARG-17 | the prose landmark | not pinned by the authored-projection tests. What holds by code: `proseLandmarkId` keeps reading the unfiltered `items()`, so its input is byte-unchanged and a flagged part is stepped over exactly as before. That a user row never carries a landmark follows from that code (a landmark needs a continuation slot or a preceding activity group); no test asserts it |

## The wire flag

`synthetic?: boolean` is an optional field on a text part
(`refs/opencode/packages/schema/src/v1/session.ts:106`). Its sibling `ignored`
(`:107`) is out of scope.

Writers in the pinned snapshot, opencode v1.18.14 — 27 non-test sites under
`packages/opencode/src`, all on USER messages: 26 attach the flag to a text
part, and one (`session/prompt.ts:881`) to the Read tool's attachment file
parts:

| File | Sites |
|---|---|
| `session/prompt.ts` | 19 (prompt-input expansions) |
| `session/reminders.ts` | 4 (`:34`, `:45`, `:64`, `:86`) |
| `session/compaction.ts` | 1 (`:534`, the "continue" nudge) |
| `tool/plan.ts` | 1 (`:68`) |
| `tool/task.ts` | 1 (`:229`) |
| `acp/content.ts` | 1 (`:248`) |

The writer sites at v1.19.6 are unverified, so the assistant-row side of the
projection is deliberately closed: a flagged part on an assistant row still
renders, exactly as before.

The flag survives the Go path, including the over-cap re-serialize of a part
(`capPartJSON`, `pkg/state/store.go`: it unmarshals the whole part and
marshals it back, so every key is kept). Inspect on a flagged row shows
`"synthetic": true`.

## Limits

- The label keeps the legacy transform, which reads the FIRST unflagged text
  part. A row of [blank authored text, later authored prose, flagged] has no
  label and falls to "(message)", as the same row did before.
- A marker row has neither a Copy nor a Retry button (see Actions), so its
  action cluster is Inspect and Fork only.
- The marker row keeps its user bubble chrome and its head. The head stays
  "You" (decided 2026-12-09): it names the recorded role, which Inspect, export
  and fork all still report as `user`. The row therefore reads "You" above
  "Not typed by you · …"; that tension is intentional, and
  `chat/messageMeta.ts` is unchanged.
- Read anchors are message-id cursors (`web/src/lib/scroll.ts`), so a restored
  position lands on the same row; only the pixel offset inside it shifts, once.
- Real-device behaviour is not covered by automation: the marker's legibility
  on a real e-ink panel, a real long-press on a phone, and repaint heat on the
  operator's GPU are the operator's to observe (headless browsers do not
  GPU-rasterize).
- A user row can show the marker, and no Copy, for a moment while its parts
  arrive (accepted limit, 2026-12-09). Upstream publishes a user message's
  parts one event each, in the order the client listed them
  (`session/prompt.ts:1047`), and expands a plain-text file part into flagged
  text placed before the file part (`:789-805`). A client that lists such a
  file part ahead of its text part therefore puts the flagged part on the wire
  before the authored one. Until the authored part arrives (the window's
  duration was not measured; it lasts until the later parts arrive) the row
  passes `showsSyntheticMarker` and fails `hasAuthoredText`.
  The row settles by itself. The composer's `buildParts`
  (`chat/createSend.ts`) and the Go verbs (`pkg/web/verbs.go`) list the text
  first, and so does upstream's own `resolvePromptParts` (`prompt.ts:159`);
  the TUI's order was not verified. No guard was added: a user row carries no
  in-flight stamp, so a "not in flight" guard would hide the marker for good
  on real rows, and a guard on the row's position would break the agreement
  between the dot and the row.

## Tests, the seed and the boot recipe

- `msgText.test.ts` — `msgTextAuthored` (mixed, injected-only, flagless
  parity with `msgTextOnly`, `synthetic: false`, missing ids),
  `firstAuthoredText` (the legacy transform as the parity oracle, both mixed
  orders), `syntheticLabel` (first non-blank line, the 120 cut, the bare
  prefix), `showsSyntheticMarker` (a fourteen-row shape table).
- `createMessageActionsText.test.ts` — Retry and both Copy payloads on user
  and assistant rows; no clipboard write on a marker row; a role-less message
  takes the legacy payloads; Inspect unchanged.
- `ChatViewAuthoredProjection.test.tsx` — hidden text absent, the chip kept,
  exactly one inert marker, no marker on flagless / blank / part-less /
  file-only rows, no marker on an ASSISTANT row and on a ROLE-LESS row whose
  only text part is flagged (the text still renders — the projection and the
  marker are role-gated), a flagged assistant part still rendered, mids order,
  the `.chat-content` parent contract, Inspect, Copy and Retry present or
  absent (user rows with authored text; assistant rows with or without text),
  the user-row Copy label, tap and context-menu copy payloads, an in-place
  `streamPart` keeping the row reference-equal. Added 2026-12-09, for the
  in-flight window the Limits describe: a part-less user row that receives its
  authored text in place keeps its row node, shows no marker and gains Copy
  and Retry; a row whose flagged part arrives first shows the marker with
  neither button, then loses the marker and gains both when the authored part
  arrives, on the same row node; and on that flagged-first row Copy and Retry
  carry the authored text only.
- `ChatViewNavigator.test.tsx` — both mixed orders, the injected-only label,
  the chip-plus-flagged case, the same dot count, a click reaching the row,
  and the row marker and its dot carrying the same text.
- `web/tests/e2e/authored-projection.spec.ts` (seed-gated, Chromium only) —
  what the unit lane cannot observe: on session `synthuser` at 390×844 touch
  with real locator input, the marker row has exactly one marker one line
  high that ellipsizes, the mixed user row has one `.md` and the file chip,
  the marker row has no Retry and no Copy button, and the desktop navigator
  dot for that turn carries the marker text. It SKIPS, with a reason naming
  the flag, on any fixture that does not serve the seed.
- Parity only (no red, byte-unchanged): `ChatViewMessageRowIdentity.test.tsx`,
  `groupParts.test.ts`, `ChatViewAssistantRun` 1–15, `ChatViewCopyHold`,
  `ChatViewCopyGestureEdge`.

### The seed

`VH_FIXTURE_SYNTHETIC_USER=1` adds session `synthuser` ("Synthetic user
rows"), four settled rows:

| Message | Shape |
|---|---|
| `syu1` | user — authored text (`syu1p`), a `file` part `notes.txt` (`syu1f`), a flagged expansion (`syu1r`) |
| `sya1` | assistant answer |
| `syu2` | user — injected-only: the compaction "continue" nudge (`syu2c`) |
| `sya2` | assistant answer |

Authored parts omit the key, as upstream does; `synthetic` is `true` on
exactly `syu1r` and `syu2c`. The block sits before the fixture's baseline
snapshot, so `/fixture/reset?session=synthuser` restores it.

### Boot recipe

The seed is opt-in and the ordinary Playwright lane does not carry it. Boot a
private server:

```bash
VH_FIXTURE_SYNTHETIC_USER=1 \
VH_FIXTURE_ADDR=127.0.0.1:<free port> \
VH_DEMO_DIR=<absolute private dir> VH_STATE_DIR=<absolute private dir> \
bash web/scripts/fixture-web.sh
```

`VH_FIXTURE_ADDR` must be set: the script silently defaults to the ordinary
lane's port otherwise. `VH_STATE_DIR` keeps the server's state out of the
system temp dir. Open `/?session=synthuser&dir=<encoded VH_DEMO_DIR>`. For
the e-ink profile set the preference `vh.prefs.einkProfile.v1` to
`{"v":1,"data":true}` in that origin's localStorage, or toggle it in
Settings.

To run the spec against that private server, point Playwright at it and keep
it from booting its own (the default lane's webServer does not carry the
flag):

```bash
PLAYWRIGHT_USE_EXISTING_WEB_SERVER=1 \
PLAYWRIGHT_BASE_URL=http://127.0.0.1:<the same port> \
VH_DEMO_DIR=<the same absolute private dir> \
npx playwright test tests/e2e/authored-projection.spec.ts --project=chromium
```

Run from `web/`. `VH_DEMO_DIR` must match the server's, because the spec
loads the session through `?dir=`. No Playwright config change is needed: the
Firefox projects are `testMatch`-scoped, so a new spec file runs on the
Chromium project alone.

## Follow-ups

- An ARG row and a fixture bullet for this rule in
  `docs/ai/chat-activity-grouping.md` (the header fixture list and the
  invariant table), with the `synthetic` writer examples now at that doc's
  prose-landmark bullet re-homed here.
- A Firefox leg for `authored-projection.spec.ts`. The spec is Chromium only
  today because the config's Firefox projects are `testMatch`-scoped to named
  files; a leg needs either a new project entry or a wider `testMatch`.
- Whether export and the session-title suggestion should also skip flagged
  user text.
