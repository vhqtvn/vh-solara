# T5 authored projection for user rows — delivery record and closeout — 2026-12-09

Date: 2026-12-09
Scope: Durable record of trait T5 of the out-of-lane chat UI lane — synthetic user-side text parts rendered as prose where upstream hides them (`P2-WEB-061` item 17) — reframed, built and landed on `main` as three commits `b18fda27`, `1e703a36`, `a7905184`, plus the follow-ups and the docs the operator ordered.
HEAD at writing: `a7905184a16d2e591ddc6f188edc73d92276e02a` (`main`). The working tree was not clean before this record was written: another session's edits to `docs/ai/chat-activity-grouping.md` and `web/tests/e2e/thinking-boundary.spec.ts` (section 12).
Plan and session: plan `2026-12-08T23-39-07-t5-authored-projection` (approved, adopted; carried), session `coord-step-hierarchy`, task contract v12. The plan file is under `.opencode/state/sessions/coord-step-hierarchy/plans/`.
Task-status rows: `P1-WEB-068` (done) and `P2-WEB-062` (todo) in `docs/planning/backlog.md`; two earlier rows were corrected, `P2-WEB-061` (items 4 and 17) and `P2-WEB-060` (one pointer). The backlog is the task-status source of truth; this file is the closeout record those rows point at.
Written by: the `build` agent acting in the `docs-steward` role, as the records of 2026-12-06 and 2026-12-08 were. The `docs-steward` model configuration is still open (`P2-HARNESS-002`).

Note on evidence tiers. In the Verification table, **verified** rows were re-derived in this session, read-only, against `a7905184`. **Carried** rows rest on the coordinator hand-off and on the build's scratch records under `tmp/agent-runs/coord-step-hierarchy/{t5,t5fu}/` (uncommitted, not durable; section 9). No session checkpoint exists for T5: the session's `memory/checkpoints/` ends with the P4 checkpoint of 2026-12-08. No test, build or browser run was repeated when this record was written. The commands that ran were read-only inspection (git log, show, diff, blame, status, rev-parse; grep; cut; ls) and the backlog normalizer (section 12).

The design authority for the authored projection is `docs/ai/chat-authored-projection.md`, landed with the projection commit. `docs/ai/chat-activity-grouping.md` remains the transcript's design authority and does not yet carry the ARG row and the fixture bullet for this rule (`P2-WEB-062` item 3).

---

## 1. Goal

T5 was the last of the five traits the Step UI hierarchy frames left open (`P2-WEB-060` item 8): OpenCode writes text into USER messages that the operator never typed — a Read-tool file expansion, a plan or task reminder, the "continue" nudge after a compaction — each part flagged `synthetic` on the wire, and vh-solara rendered it as if the operator had said it. The 2026-12-08 record left it as "a separate presentation-policy brief (S3 and S4), not started".

The operator then ordered a study of whether T5 is needed and needs a reframe ("study xem T5 cần k, cần reframe k, cần làm thì làm luôn"; carried — study whether T5 is needed, whether it needs a reframe, and if so do it in the same lane), a debate ("debate"), the commit ("commit") and the follow-ups with their docs ("do the followups, docs").

## 2. What landed

All on `main`, in this order, each through the gated commit (carried). Full SHAs: `b18fda276484c0b3e432ccd0d69c9ccb23c999d5`, `1e703a363c7de819160d5270cea2735a8d7ac47c`, `a7905184a16d2e591ddc6f188edc73d92276e02a`. One foreign commit, `8e6e560`, sits between the first two (section 3).

| Commit | Date (+0700) | Slice | Files | What it does |
|---|---|---|---|---|
| `b18fda27` | 2026-12-09 12:49:47 | seed | 2, +410/−0 | `fixtures: add opt-in synthetic-user seed`. Session `synthuser` behind `VH_FIXTURE_SYNTHETIC_USER=1`: a mixed user row (authored text, a file chip, a flagged expansion) and an injected-only row (the post-compaction nudge), each followed by a settled assistant answer. With the variable unset the fixture output is unchanged; four tests in the new `pkg/fixtures/opencode_synthetic_user_test.go` pin absence by default, the shape, reset, and that the default seeds are identical. |
| `1e703a36` | 2026-12-09 14:46:29 | projection | 12, +1195/−15 | `web: show authored text only on user rows`. On user rows a text part flagged `synthetic` is left out of the row, of Copy and Retry, and of the navigator label. A row left with nothing visible shows one inert one-line marker. Retry only on user rows that carry authored text; no clipboard write on a user row without authored text. The filter and the marker are both role-gated, so assistant and role-less rows are untouched. New design note `docs/ai/chat-authored-projection.md`, two new unit test files. |
| `a7905184` | 2026-12-09 16:05:43 | follow-up | 9, +533/−155 | `web: hide Copy on user rows without authored text and pin the marker clipping`. `MsgActions.canCopy`, fed by the same predicate as the Retry gate; the label "Copy message" on user rows; comments and the design note describe the landed behaviour. New `web/tests/e2e/authored-projection.spec.ts`: Chromium only, skips loudly unless the fixture serves `synthuser`. |

What a user sees:

- **A user turn that carries an injected part.** The operator's own text is all that reads as the message. A file expansion, a reminder or the nudge no longer appears as a paragraph they seem to have typed.
- **A turn that was only injected material** (a whole "Continue if you have next steps…" turn) keeps its row, its head "You", its id and its place in the transcript, and shows one dim line: `Not typed by you · ` followed by the first line of the hidden text, clipped. It offers Inspect and Fork, no Copy and no Retry.
- **Copy on a user row** reads "Copy message"; a tap, a hold and a right-click all copy the same authored text. It is not offered on a user row that has nothing to copy.
- **The navigator** labels each user turn with its first authored text, and a marker turn with the marker line. The number of dots is unchanged.
- **Nothing else changes.** Assistant rows, a row whose role is not yet known, Inspect, export, fork and the session-title suggestion read every part as before.

Not landed in this lane: the ARG row and the fixture bullet in `docs/ai/chat-activity-grouping.md` (dirty from another session); a Firefox leg for the spec; a decision on export and the title suggestion (section 7).

Push state: the local `origin/main` ref is `adb06e4`; 23 commits sit above it, 3 of them this trait's (verified; local remote-tracking ref, no fetch). No tag decorates the three commits; whether any tag contains them was not verified (section 11). Push is the operator's call (`make push-checked`). PR status was not checked; this session had no network access.

## 3. Decisions

Operator decisions (carried from the hand-off and the build's scratch records):

- **T5 is needed, and it was reframed.** The operator's order is quoted in section 1. The plan replaced the brief's two slices: S3, an optional navigator-only preparation (`brief.md:124-129`), and S4, a recoverable presentation whose policy keeps raw Copy, Retry and export raw (`brief.md:131-137`). The landed design is the plan's: the row, Copy, Retry and the navigator label all read authored text only, one marker stands in for a row left empty, and Inspect, export and fork keep the raw data. That the plan was approved and adopted is carried; that the two designs differ is read from the two documents (Findings).
- **The marker wording by a debate rubric, at the operator's order.** "Not typed by you" (B) over "Added by OpenCode" (C), narrowly; "Auto-injected message" (A) was built first and set aside for its cost at phone width. The rubric's scores are not in this record. The wording lives in one constant, `SYNTHETIC_MARKER_PREFIX` (`web/src/lib/msgText.ts:88`), whose comment records the decision.
- **The head label stays "You".** It names the recorded role, which Inspect, export and fork all still report as `user`; `chat/messageMeta.ts` is unchanged (carried for the file).
- **"commit".** The operator ordered the commit after the debate.
- **"do the followups, docs".** The review follow-ups became `a7905184`; the docs are this record, the ledger and the two notes named in section 12.
- **The in-flight guard was waived by the coordinator** on the build's evidence (carried; section 7).

Carried from earlier lanes and not reopened here: T2 and T4 stay "leave"; the assistant-row side of the projection stays closed until the writer sites at v1.19.6 are verified.

Process facts of the lane (carried): the first review of the projection was blocked on a marker that was not role-scoped, and was fixed with two regression cases (the design note's test inventory lists the two that pin the gate: an assistant row, and a role-less row whose only text part is flagged); the first commit attempt was refused by the gate because a foreign commit landed during the review. That foreign commit is `8e6e560` (2026-12-09 13:57:45 +0700, `docs/ai/chat-activity-grouping.md` and `web/tests/e2e/thinking-boundary.spec.ts`), verified to sit between the seed and the projection.

## 4. Perceptual outcome

No operator observation of the landed UI on a device is on record for T5. Frames of the three candidate wordings and of a "System" head variant were built as scratch (carried); whether the operator viewed them before choosing is not on record. The real-device pass has not been reported, and no BEFORE/AFTER judgement by the operator was carried into this record. The outcome is recorded as **not yet judged**.

## 5. Validation (full vs targeted)

Every row is **carried**: run by the build agents on the slice bytes named, before the slice was committed. Nothing was re-run for this record.

| Scope | Bytes the run is bound to | Full | Targeted |
|---|---|---|---|
| Seed (`b18fda27`) | the seed slice bytes; the Go tree is byte-identical from `b18fda27` to `a7905184` (verified) | gofmt clean; `go build ./...` | `go test ./pkg/fixtures/...` ok in 21.9 s, `./pkg/aggregator/` 33.6 s, `./tests/e2e/` 184.4 s (package-scoped: three packages, not the Go unit tree); the four tests of `opencode_synthetic_user_test.go`, inside the fixtures run; the default-output fingerprint with the flag off and on, taken out of tree |
| Projection (`1e703a36`) | the projection bytes before the role gate (the probe, the unit count of that tree); the final slice tree (the parity specs) | typecheck full, exit 0; web unit full: 296 files, 4185 passed, 1 skipped | the seed-gated probe: 148 of 148 assertions over 8 cells (Chromium + Firefox × 390×844 touch + 1280×800 × e-ink off + on), captured 2026-12-09T04:58:14Z–04:58:49Z. The parity specs `polish`, `ux`, `assistant-run`, `attachment-paste` (21 tests, one worker, no retries): on the slice tree 21 passed ×4 and 20 passed + `ux.spec.ts:78` failed ×2; on a control built from HEAD without T5, 21 passed ×3 and 20 passed + the same failure ×1. The BEFORE probe, on the unchanged SPA: exit 1, 42 of 67 assertions failed |
| Follow-up (`a7905184`) | the final bytes | typecheck full clean; web unit full: 296 files, 4189 passed, 1 pre-existing skip, 0 failed | `authored-projection.spec.ts`: 2 passed with the flag on, 2 skipped without it; the parity specs 21 passed on a fresh fixture, with `ux.spec.ts:78` failing once |

> Correction, 2026-12-09 (labels only; nothing was re-run). The seed row first listed the three `go test` runs in the Full column. They are package-scoped and therefore targeted: three packages, not the Go unit tree. They now sit in the Targeted column. No command or result changed, and every row stays carried.

- **B1 — full verification: partial, and carried.** Full runs exist for the typecheck and the web unit lane on the final bytes, and for `gofmt` and `go build ./...` on the seed bytes. The three `go test` runs on the seed bytes are package-scoped and are targeted, not full. The Go tree's identity between the seed commit and the final commit is verified here, so those Go runs speak for the Go bytes at `a7905184`; the runs themselves are carried. This record binds no run to a commit SHA by its own means: that binding rests on the build's reports and the gate's tree hash (carried). The web unit count on the `1e703a36` bytes is not reported separately after the role gate; the final-bytes count covers those bytes plus the follow-up. Not reported for T5: the full web e2e lane, lane 4 (docker-gated), lanes 7–10 (no host-web path), the Go unit tree as a whole, and the integration lane. Every browser run was headless; nothing was observed about GPU heat.
- **B2 — clean transition state.** Each commit landed through the gate (carried). The gate refused one attempt because a foreign commit landed during the review, and the commit was retried (carried). At writing the working tree holds two foreign changes (section 12). This record's own slice is six paths: `docs/planning/backlog.md`, `docs/planning/archive/backlog-archive-2026-q4.md`, `docs/planning/archive/index.md`, this file, `docs/ai/chat-authored-projection.md` and `docs/planning/current-index.md`. No global clean-tree claim is made.
- **A — declared-scope coverage (structural only).** Study and reframe: done, as the approved plan (the plan file exists; its approval is carried). Debate: done, as the wording decision (carried). Commit: done, three commits (verified). Follow-ups and docs: the follow-up commit `a7905184` (verified) and this record. The ten follow-ups of the hand-off each have a row in section 8 and an item in `P2-WEB-062`; none was fixed here. That each is accounted for proves coverage, not that any was examined beyond its row.
- **Reviewers.** Whether any commit reviewer re-ran a validation command was not supplied to this record; no review record was opened for it.

## 6. Behavioral closure

Three declarations, one each for the row, the Copy and Retry payloads, and the navigator. Each is a declaration of crux consistency, not a proof that the cited path ran. The command receipts are carried from the build reports named in section 5.

All three are `result: skipped` with `interaction_evidence: mechanism`, on the coordinator's instruction: every browser run was headless, on a private fixture server, and the operator's real-device pass has not been reported. The receipts are **structural completeness only**. The gate checks that each receipt is present and internally consistent; it does not verify that a user's event reached the handler in the real runtime.

```behavioral-closure
verdict: inconclusive
result: skipped
path: a user row shows authored text only — a text part flagged synthetic is not rendered and everything else keeps its place and order; a row left with nothing visible shows one inert one-line marker (the prefix, a middle dot and a clipped preview of the flagged text) and offers neither Copy nor Retry (web/src/components/chat/MessageParts.tsx, web/src/components/chat/MessageRow.tsx, web/src/lib/msgText.ts)
verifier: web/tests/unit/ChatViewAuthoredProjection.test.tsx (the mounted row contract) and the seed-gated web/tests/e2e/authored-projection.spec.ts (the one-line clip and the missing buttons at 390×844 touch)
command: cd web && npx playwright test tests/e2e/authored-projection.spec.ts --project=chromium (targeted, against a private fixture booted with VH_FIXTURE_SYNTHETIC_USER=1)
interaction_touching: true
interaction_action: a reader looking at a user turn that carries an injected part, and a finger tap on the Copy button of a mixed row
interaction_target: the injected text is not on the row; a row with nothing else shows one marker one line high; a mixed row keeps its text, its file chip and its Copy; a marker row has no Copy and no Retry to tap
interaction_environment: headless Chromium and headless Firefox driven by Playwright (the probe) and headless Chromium (the spec) on a private fixture server booted with the flag, SPA built from the slice bytes — not the operator's device, phone or e-ink panel
interaction_verifier: the spec run (2 passed with the flag on) and the scratch probe (148 of 148 assertions over 8 cells); no real-device verifier has run
interaction_outcome: not observed on a real device — the marker's legibility on e-ink, and whether anything wanted is hidden in real sessions, are the operator's to observe
interaction_tree: the 1e703a36 slice bytes before the role gate (the probe, uncommitted at the time), extended by a7905184a16d2e591ddc6f188edc73d92276e02a (the spec)
interaction_evidence: mechanism
receipt: carried, not re-run for this record — probe: exit 0, 148 assertions, 148 passed; spec: 2 passed with the flag on, 2 skipped without
```

```behavioral-closure
verdict: inconclusive
result: skipped
path: on a user row a tap, a long-press and a right-click on Copy all write the authored text only, and Retry re-sends the authored text only; a user row without authored text issues no clipboard write; on every other row the three actions take the pre-projection path byte-for-byte (web/src/components/chat/createMessageActions.ts, web/src/lib/msgText.ts)
verifier: web/tests/unit/createMessageActionsText.test.ts (the payloads), web/tests/unit/ChatViewAuthoredProjection.test.tsx (the tap and context-menu payloads, the user-row Copy label), and the scratch probe's real gestures (a touch tap, a 650 ms pointer hold, a Retry click, each read back from the clipboard)
command: npm --prefix web run test:unit (full lane 5 on the final bytes); the scratch probe (targeted, section 9)
interaction_touching: true
interaction_action: a finger tap and a real long-press on the Copy button of a mixed user row on a phone; a right-click on a desktop; a tap on Retry
interaction_target: the clipboard and the re-sent prompt carry the authored text only, never the flagged expansion; the row's Copy button is labelled "Copy message"
interaction_environment: jsdom for the unit lane (no real browser event model); headless Chromium and headless Firefox with Playwright locator input for the probe — not the operator's device, and not Android Chrome's long-press (a contextmenu followed by a synthesized click; carried)
interaction_verifier: the unit lane (4189 passed on the final bytes) and the probe's gesture assertions; no real-device verifier has run
interaction_outcome: not observed on a real device — a real long-press on a real phone is the operator's to observe
interaction_tree: the 1e703a36 slice bytes before the role gate (the probe); the final bytes a7905184a16d2e591ddc6f188edc73d92276e02a (the unit lane)
interaction_evidence: mechanism
receipt: carried, not re-run for this record — probe: one clipboard write per gesture, each equal to the authored text; web unit full 296 files / 4189 passed / 1 pre-existing skip
```

```behavioral-closure
verdict: inconclusive
result: skipped
path: the navigator dot of a user turn is labelled with the turn's first authored text, and with the marker text on a turn that shows the marker, so the dot and the row always agree; a click on the dot brings the row into the viewport; the dot count is unchanged (web/src/components/chat/createNavigator.ts)
verifier: web/tests/unit/ChatViewNavigator.test.tsx (the labels, through the real ChatView) and the desktop half of web/tests/e2e/authored-projection.spec.ts (the dot's accessible name, its hover preview and a real click)
command: cd web && npx playwright test tests/e2e/authored-projection.spec.ts --project=chromium (targeted, against the private flagged fixture)
interaction_touching: true
interaction_action: a pointer hover over the second navigator dot, then a click on it, on a desktop viewport
interaction_target: the dot's accessible name and its preview carry the marker text; the click scrolls the marker row into the viewport
interaction_environment: jsdom with shadowed geometry for the unit lane; headless Chromium on the private flagged fixture for the spec — not the operator's device; the navigator is desktop-only, so a phone viewport does not show it
interaction_verifier: the spec run (the desktop test) and the probe's desktop cells; no real-device verifier has run
interaction_outcome: not observed on a real device
interaction_tree: the 1e703a36 slice bytes before the role gate (the probe), extended by a7905184a16d2e591ddc6f188edc73d92276e02a (the spec)
interaction_evidence: mechanism
receipt: carried, not re-run for this record — probe: the second dot's accessible name equals the marker text on every desktop cell, and the click targets the marker row; spec: 2 passed with the flag on
```

What the receipts do not cover: no physical device, display or GPU; the probe's bytes predate the role gate, and the committed pin is Chromium only; no T5 test pins the one-time read-position shift (it rests on the message-id cursors of `web/src/lib/scroll.ts`, by construction); nothing shows that a person finds the wording right.

Reading of the three: none may be cited as verified. Each routes to the operator's real-device pass (section 10, item 4). This is the 2026-12-08 record's class: a headless run is mechanism evidence there and here.

No decision-record block is declared: this plan ran under the plan system, with no card under `.local/coordinator/tasks/`, so there are no card decision items to carry. The operator decisions are in section 3.

## 7. Known limits

Kept on purpose, judged by the operator for later, or left open with a trigger; none is a defect by itself. The first five items are the design note's Limits as it landed; the seventh is the bullet this record added to that list. Ledger pointer: `P2-WEB-062`.

- **The navigator label keeps the legacy transform**, which reads the FIRST unflagged text part. A row of [blank authored text, later authored prose, flagged] has no label and falls to "(message)", as it did before.
- **A marker row's action cluster is Inspect and Fork only.**
- **The marker row keeps its head "You"** above "Not typed by you · …"; the tension is intentional.
- **Read anchors are message-id cursors**, so a restored position lands on the same row and only the pixel offset inside it shifts, once. No T5 test pins this.
- **Real-device behaviour is not covered by automation** (headless browsers do not GPU-rasterize).
- **The assistant-row side is closed.** The writer table in the design note rests on the v1.18.14 snapshot — 27 sites, re-counted here in `refs/opencode`: 19 in `session/prompt.ts`, 4 in `session/reminders.ts`, 1 each in `session/compaction.ts`, `tool/plan.ts`, `tool/task.ts` and `acp/content.ts`. The sites at v1.19.6 are unverified, so a flagged part on an assistant row still renders.
- **The in-flight window (accepted; added to the design note's Limits by this record).** Upstream publishes a user message's parts one event each, in the order the client listed them (`session/prompt.ts:1047`), and expands a plain-text file part into flagged text placed before the file part (`:789-805`). A client that lists such a file part ahead of its text part therefore puts the flagged part on the wire before the authored one; until the authored part arrives (the window's duration was not measured; it lasts until the later parts arrive) the row shows the marker and offers no Copy. vh-solara's composer (`createSend.ts:313`) and upstream's own `resolvePromptParts` (`prompt.ts:159`) list the text first, and the Go verbs send a single text part (`verbs.go:211`, `:315`); no known builder orders parts the other way, and the TUI's order is not verified (carried). The guard was waived by the coordinator on the build's evidence: a user row carries no in-flight stamp, so a "not in flight" guard would hide the marker for good on real rows, and a guard on the row's position would break the agreement between the dot and the row.
- **Export and the session-title suggestion still read flagged user text.** Whether they should skip it is the third item of the design note's Follow-ups. It is not among the hand-off's ten and is not a ledger item (Findings).
- **Pre-existing, not from T5: an assistant row with no text yet shows an enabled Copy that writes an empty string.** `createMessageActions.ts:64-67` refuses the empty write on user rows only, and `ChatViewAssistantRun.test.tsx:335` pins the empty write on an assistant row.
- **Test seams.** The spec is Chromium only and skips wherever the fixture is booted without the flag; no unattended lane sets it. No test streams authored text onto a part-less user row and asserts that Copy appears. The probe that holds the gesture evidence is uncommitted scratch, on bytes that predate the role gate. The parity runs carry the pre-existing intermittent `web/tests/e2e/ux.spec.ts:78`. *Resolved 2026-12-09 by `90091ae9`:* three mounted pins at `web/tests/unit/ChatViewAuthoredProjection.test.tsx:371`, `:392` and `:421` (line numbers at `5bfa5eef`) — a part-less user row that receives its authored text in place keeps its row node, shows no marker and gains Copy and Retry; a row whose flagged part arrives first loses its marker and gains both when the authored part lands, on the same row node; on that flagged-first row Copy and Retry carry the authored text only. Read for this note, not re-run: the passing run is the S2 build's report.
- **Comment drift** in `web/tests/unit/ChatViewNavigator.test.tsx`: three in-body line references into `ChatView.tsx` (`:297`, `:493`) and a header that still calls `jumpToMsg` an unconditional smooth scroll (`:18-19`; it is instant under the e-ink profile, `:463`).
- **Scratch.** The probe record, the parity tally and the in-flight evidence are written down only under `tmp/agent-runs/coord-step-hierarchy/{t5,t5fu}` (section 9).

## 8. Open follow-ups

Ledger pointer: `P2-WEB-062` (items 1–10). The ledger row carries the full triggers; the table is the index.

| # | Follow-up | Trigger | Ledger |
|---|---|---|---|
| 1 | Real-device check owed: the marker legible and one line on a real e-ink panel; a real long-press copies the authored text only; nothing wanted is hidden in real sessions; the one-time read-position shift lands on the same turn | Before citing any T5 interaction outcome as verified | `P2-WEB-062` (1) |
| 2 | The seed-gated spec never runs in an unattended lane (no workflow sets `VH_FIXTURE_SYNTHETIC_USER=1` or `VH_FIXTURE_STEP_HIERARCHY=1`); a Firefox leg needs `web/playwright.config.ts` | The Playwright config is touched | `P2-WEB-062` (2) |
| 3 | The ARG row and the fixture bullet for `docs/ai/chat-activity-grouping.md`; the writer examples at its `:228-236` (at the `a7905184` blob) belong in the design note | The next change to that doc, once no other session has it dirty | `P2-WEB-062` (3) |
| 4 | Pre-existing, not from T5: `web/tests/e2e/ux.spec.ts:78` is intermittent (composer queue flow) | The flake recurs, or the spec is touched | `P2-WEB-062` (4) |
| 5 | Pre-existing: an assistant row with no text yet shows an enabled Copy that writes an empty string | `MessageRow.tsx` or `createMessageActions.ts` is touched | `P2-WEB-062` (5) |
| 6 | No test streams authored text onto a part-less user row and asserts that Copy appears. **Resolved 2026-12-09 by `90091ae9`** (three mounted pins; the note is in section 7) | `MessageRow.tsx` is touched | `P2-WEB-062` (6) |
| 7 | Accepted limit: the in-flight window, whose duration is unmeasured (section 7) | A client that orders parts that way is found or added, or the marker is seen flashing in a real session | `P2-WEB-062` (7) |
| 8 | Comment drift in `web/tests/unit/ChatViewNavigator.test.tsx` | The file is touched | `P2-WEB-062` (8) |
| 9 | Unverified upstream fact: the `synthetic` writer sites at OpenCode v1.19.6 | `pkg/opencode/db.go` is touched (a pin bump); the same trigger as `P2-WEB-060` (4) | `P2-WEB-062` (9) |
| 10 | The prevalence command offered to the operator for real data was not reported back | The operator | `P2-WEB-062` (10) |

The triggers of items 3, 5 and 10 were not supplied by the hand-off; the ones in the ledger row are this record's proposal. Items 4 and 5 are pre-existing and are recorded here for a home, not as T5 defects.

## 9. Capture reproducibility

The probe and the parity runs are scratch under `tmp/agent-runs/coord-step-hierarchy/` and are not committed: `t5/behavioral-closure.md` (the probe record, the parity table and the control), `t5/receipts.jsonl`, `t5/frames-index.md`, `t5/slice1-fingerprint-{BEFORE,AFTER}.txt`, the frames under `t5/fx/` and `t5/ab/`, and `t5fu/` (the follow-up's `boot-fixture.sh`, `run-pw.sh`, the `pw-on` and `pw-off*` runs, and `item3-transient-marker-evidence.md`).

Each run booted a private fixture server with `VH_FIXTURE_SYNTHETIC_USER=1` through `web/scripts/fixture-web.sh` (the design note's "Boot recipe"); the probe listened on `http://127.0.0.1:8095` (carried). The reported probe run was `vh-agent-harness exec node tmp/agent-runs/coord-step-hierarchy/t5/fx/capture.mjs --boot 12 --phase after --built B`. The committed pins are `web/tests/e2e/authored-projection.spec.ts` and the unit files the design note lists; the spec runs against a private server booted by the recipe. A headless frame is not device evidence (section 6).

## 10. What the operator still has to do

1. **Land these records** through the committer — three commits, in order (section 12).
2. **Push** is the operator's call (`make push-checked`): 23 commits sit above the local `origin/main` ref at writing, 3 of them this trait's.
3. **Rebuild and restart the live instance** to see the result.
4. **The real-device pass for T5**: the marker legible and one line on a real e-ink panel; a real long-press on a phone copies the authored text only; nothing wanted is hidden in real sessions; the one-time read-position shift lands on the same turn. Nothing in section 6 may be cited as verified before it.
5. **Report the output of the prevalence command**, if it is still wanted (`P2-WEB-062` item 10).
6. **Free `docs/ai/chat-activity-grouping.md`** so the ARG row and the fixture bullet can land (`P2-WEB-062` item 3).
7. **Decide** whether the design note's third follow-up (export and the session-title suggestion) becomes a ledger item (section 7).
8. **Fix the `docs-steward` model configuration** (`P2-HARNESS-002`).
9. **Scratch.** `tmp/agent-runs/coord-step-hierarchy/{t5,t5fu}` is uncommitted; it is removed by the coordinator's cleanup after the operator has looked. The session that wrote this record created no scratch.

## 11. Review infrastructure and harness

- The `docs-steward` agent's model configuration is still open; this record was written by the `build` agent in that role (`P2-HARNESS-002`).
- **One deny fired and was not worked around.** `git tag --contains a7905184` was refused by shell-guard's `git-mutation-bypass` rule: a read-only use of a verb the rule blocks by name. It was not retried in another form. Tag decoration was read from `git log --decorate` instead; whether a tag contains the three commits is unverified.
- **The tooling was stricter than the hand-off assumed.** `exec-ro` accepted `git rev-parse`, `log`, `show`, `diff`, `blame`, `grep`, `cut`, `wc`, `ls` and `date`; the row comparison ran through `exec bash -c`. zsh expanded an unquoted bracket pattern in one grep, which was rerun quoted. The Grep tool widened a single-file `path` to its parent directory, so single-file locators were bound with `grep -n <file>` or the Read tool. The `exec-ro` classifier separately refused a `grep` whose pattern carried a backtick; the closure blocks in section 6 were checked with the Read tool instead.

## 12. Ledger changes in this record

Two rows were added to `docs/planning/backlog.md`, two earlier rows were corrected, and the normalizer was run in write mode.

- **Working tree at writing.** The last `git status --porcelain` before this record's report (the Verification table, the row "This record's own files"). This record's files: `docs/planning/backlog.md`, `docs/planning/archive/backlog-archive-2026-q4.md`, `docs/planning/archive/index.md`, `docs/ai/chat-authored-projection.md`, `docs/planning/current-index.md` (modified) and this file (new). Foreign, untouched: another session's `docs/ai/chat-activity-grouping.md` and `web/tests/e2e/thinking-boundary.spec.ts`.
- **Rows.** `P1-WEB-068` (done, first in `Done`, line 98): the trait, the three commits, the decisions, the validation with its carried label, the follow-up pointer. `P2-WEB-062` (todo, in `Later` after `P2-WEB-061`, line 91): ten numbered items with triggers. The new Later row says in its Notes that it was filed straight into the ledger on the coordinator's instruction and bypasses transport-card intake, as `P2-WEB-061` and `P2-HARNESS-003` were before it.
- **Corrections.** `P2-WEB-061` item 4 (line 90) now names the `synthuser` seed in its flag-gap list and points at `P2-WEB-062` (2); its item 17 marks T5 as landed, names `P1-WEB-068` and leaves no trigger. `P2-WEB-060`'s Notes (line 88) point the capture recipe at "section 11 (Capture reproducibility)" of the 2026-12-06 checkpoint; section 8 there is "Open follow-ups".
- **IDs.** Both were free across the ledger, the four archive files, `.local/coordinator/`, `docs/` and every tracked file before this record.
- **Normalizer.** Before the edit, `--check` exited 0 (`Done kept in main backlog: 12`, `Later: 27`, `2026-q4: 11 done`, `Pending file updates: none`). After the edit, `--check` reported `Backlog cleanup required` with no cell or duplicate-ID error. The write pass moved one row. After it, `--check` exits 0: `Later: 28`, `Done kept in main backlog: 12`, `2026-q4: 12 done`, `Pending file updates: none`.
- **The row that moved.** `P1-WEB-058` (done 2026-10-30, the oldest `done` row) from `docs/planning/backlog.md` to `docs/planning/archive/backlog-archive-2026-q4.md`, line 12, between `P1-DOCS-004` and `P1-WEB-055`. It is **byte-identical**: `diff` of the row in `HEAD:docs/planning/backlog.md` against the row in the archive file exits 0. The archive index count went from 11 to 12 in both `docs/planning/archive/index.md` and the ledger's Archive Index. The ledger diff has five hunks and nothing else: HEAD lines 41, 88, 90 and 108 changed, and the new Done row is inserted after HEAD line 96 (line 98 of the new file). `git diff --numstat` → `5 4`, and `1 0`, `1 1` for the two archive files.
- **Commit plan** (the `backlog` skill's two-commit normalizer protocol, then the record; nothing is committed at writing):
  1. `docs/planning/backlog.md` **alone** — a backlog-only acquire.
  2. Immediately after, `docs/planning/archive/backlog-archive-2026-q4.md` and `docs/planning/archive/index.md` **together** — the archive-companion commit. Nothing else in either commit.
  3. `docs/checkpoints/2026-12-09-t5-authored-projection-closeout.md`, `docs/ai/chat-authored-projection.md` and `docs/planning/current-index.md` **together** — the record with its two notes.
  Run `vh-agent-harness exec node .opencode/scripts/normalize-backlog.js --check` before the first commit and again after the second; the committer cannot run `node`, so `build` or the operator runs it.

Two notes changed outside `docs/planning/`: `docs/ai/chat-authored-projection.md` gained one bullet in its Limits (the in-flight window, 15 lines added), and `docs/planning/current-index.md` now names this record as the Latest Checkpoint, with its pointers heading dated 2026-12-09.

## Verification

Commands ran in the session that wrote this record (2026-12-09), read-only, against the working tree at `a7905184` plus this record.

| Claim | Verifying command/output | Verified |
|-------|--------------------------|----------|
| The three commits are on `main`, in the stated order, with one foreign commit between the first two | `git log --oneline -14` → `a790518`, `1e703a3`, `8e6e560`, `b18fda2`, …; `git rev-parse --abbrev-ref HEAD` → `main` | yes |
| Full SHAs, parents, subjects, dates | `git show -s --format=%H%n%P%n%ci%n%ai%n%s%n%b` on the three → the SHAs in section 2; author and committer dates 2026-12-09 12:49:47, 14:46:29, 16:05:43 (+0700) | yes |
| File counts and line counts | `git show --shortstat --numstat --format=%h` → 2, 12, 9 files; +410/−0, +1195/−15, +533/−155; `pkg/fixtures/opencode.go` +86; the new Go test 324 lines; the new spec 232 lines | yes |
| What each commit does (section 2) | the commit bodies from the same `git show` | yes |
| HEAD at writing | `git rev-parse HEAD` → `a7905184a16d2e591ddc6f188edc73d92276e02a` | yes |
| The foreign commit between the first two | `git show --stat --format=%h%n%ci%n%s 8e6e560` → 2026-12-09 13:57:45 +0700, `docs/ai/chat-activity-grouping.md` and `web/tests/e2e/thinking-boundary.spec.ts` | yes (that it is there and what it touched) |
| Push state: `origin/main` at `adb06e4`, 23 commits above it, 3 of this lane | `git log --oneline -1 origin/main` → `adb06e4`; `git rev-list --count origin/main..main` → `23`; `git log --oneline origin/main..main` → the three among the 23 | yes (local remote-tracking ref; no fetch) |
| No tag decorates the three commits | `git log --oneline --decorate -3` → only `HEAD -> main` | yes, that no tag points at them; no — containment (`git tag --contains` was denied, section 11) |
| The plan file exists | `ls -la .opencode/state/sessions/coord-step-hierarchy/plans/` → `2026-12-08T23-39-07-t5-authored-projection.md`, 74323 bytes, modified 2026-12-09 06:39 | yes (present); approval and adoption — no, carried |
| No session checkpoint for T5 | `ls -la .opencode/state/sessions/coord-step-hierarchy/memory/checkpoints/` → 14 files, the last `2026-12-08T14-42-41-p4-committed-corrective-lane-done.md` | yes |
| The follow-up scope | `Read .opencode/state/sessions/coord-step-hierarchy/memory/task-contract.md` → "Task contract v12 — T5 follow-ups" | yes, that the record says so |
| The brief's S3 and S4 | `Read tmp/agent-runs/coord-step-hierarchy/brief.md:124-137` | yes |
| Four Go tests | `grep -n '^func Test' pkg/fixtures/opencode_synthetic_user_test.go` → `:56`, `:102`, `:218`, `:289` | yes (read; not run) |
| The Go tree is byte-identical from `b18fda27` to `a7905184` | `git diff --name-only b18fda27 a7905184 -- pkg cmd tests tools go.mod go.sum` → no output | yes |
| The flag is read only by the fixture, and no unattended lane sets it | `git grep -n VH_FIXTURE_SYNTHETIC_USER` → the design note, `pkg/fixtures/opencode.go:771-777`, the Go test, the spec; neither flag has a match under `.github/` | yes |
| The Firefox projects are `testMatch`-scoped | `grep -n testMatch web/playwright.config.ts` → `:69`, `:80`, `:91`, `:104`, `:116` | yes |
| The spec: two tests, Chromium only, skips loudly | `Read web/tests/e2e/authored-projection.spec.ts:1-72`; the tests at `:91` and `:165` | yes (read; not run) |
| `ux.spec.ts:78` is the composer queue test | `Read web/tests/e2e/ux.spec.ts:78-97` | yes (the line); the intermittency — no, carried |
| The empty Copy write on an assistant row is pinned | `Read web/tests/unit/ChatViewAssistantRun.test.tsx:327-335` → `expect(writes).toEqual([""])`; `Read web/src/components/chat/createMessageActions.ts:59-72` | yes (read; not run) |
| The code paths named in section 6 | `Read` → `MessageParts.tsx:297-310`, `MessageRow.tsx:183-188`, `:260`, `:309-310`, `createNavigator.ts:97`, `msgText.ts:88-158` | yes (read) |
| No test streams authored text onto a part-less user row | `grep -n streamPart web/tests/unit/ChatViewAuthoredProjection.test.tsx` → `:341` and `:356`, both adding a flagged part. **Superseded 2026-12-09, resolved by `90091ae9`:** at `5bfa5eef` the same two calls are at `:347` and `:362`, and five more are at `:381`, `:399`, `:410`, `:424` and `:426`; `:381` is authored text streamed onto a part-less user row, and its case asserts Copy and Retry | yes, for that file's two uses; the absence across every test file — no, carried |
| Comment drift in the navigator test | `Read web/tests/unit/ChatViewNavigator.test.tsx:1-62` → `:18-19`; `grep -n -E ':[0-9]+'` on the file → `:297` (`~L958`, `~L1413`), `:493` (`L1559-1562`); the e-ink test at `:463` | yes (the text); whether the cited `ChatView.tsx` lines are right — no, not checked |
| The writer table's 27 sites | `grep -n 'synthetic: true'` over the six files in `refs/opencode` → 19 + 4 + 1 + 1 + 1 + 1 | yes, for the local snapshot; that the snapshot is v1.18.14 — no, carried |
| The in-flight evidence | `Read refs/opencode/packages/opencode/src/session/prompt.ts:784-807`, `:1046-1047`, `:157-159`; `Read web/src/components/chat/createSend.ts:312-324`; `Read web/src/lib/reduce.ts:86-88`; `grep -n '"text"' pkg/web/verbs.go` → `:211`, `:315` | yes, for the lines read; the event order through the Go path and "no other builder" — no, carried |
| The `:228-236` locator | `git blame -L 224,240 HEAD -- docs/ai/chat-activity-grouping.md` → `:228` "WHICH text part carries it", `:230-236` the `synthetic` sub-bullet; the working-tree copy has them at `:235-236` | yes |
| The 2026-12-06 checkpoint's sections | `grep -n '^## '` → `:177` "8. Open follow-ups", `:213` "11. Capture reproducibility" | yes |
| The IDs were free | `grep -rlE` for `P1-WEB-06[89]`, `P1-WEB-07`, `P2-WEB-06[2-9]`, `P2-WEB-07` over `docs` and `.local/coordinator` → only the two earlier checkpoints' regex strings; `git grep -l` for the four exact IDs → no match | yes |
| Normalizer baseline | `--check` before the edit → exit 0, `Later: 27`, `Done kept in main backlog: 12`, `2026-q4: 11 done`, `Pending file updates: none` | yes |
| The new rows are 7-cell with unique IDs | `--check` after the edit → `Backlog cleanup required` with the summary, no `Expected 7 cells`, no `Duplicate task ID` | yes |
| Which row moved, and byte identity | write pass, then `--check` → exit 0, `Later: 28`, `Done kept in main backlog: 12`, `2026-q4: 12 done`, `Pending file updates: none`; `diff` of `HEAD:docs/planning/backlog.md`'s `P1-WEB-058` row against the archive file's → exit 0; `git diff -U0 -- docs/planning/archive` → `@@ -11,0 +12 @@` | yes |
| The normalizer changed only the expected lines | `git diff -U0 -- docs/planning` hunk headers → archive line 12, index line 9; in the ledger five hunks — HEAD lines 41, 88, 90 and 108 changed, an insertion after HEAD line 96; `git diff --numstat` → `1 0`, `1 1`, `5 4` | yes |
| Row line numbers after normalization | `grep -n -o -E` on the row heads → `:88`, `:90`, `:91`, `:92`, `:98`, `:99` in the ledger; `:11`, `:12`, `:13` in the archive; `wc -l` → 118 and 25 | yes |
| The two row corrections | `grep -n -o` → `:88` "section 11 (Capture reproducibility) of the checkpoint."; `grep -c 'NO LONGER OPEN'` → `1` | yes |
| The two notes | `git diff --numstat` → `15 0` for the design note, `2 2` for the index; `wc -l` → 310 and 28 | yes |
| This record's own files | `git status --porcelain` → ` M docs/ai/chat-authored-projection.md`, ` M docs/planning/archive/backlog-archive-2026-q4.md`, ` M docs/planning/archive/index.md`, ` M docs/planning/backlog.md`, ` M docs/planning/current-index.md`, `?? docs/checkpoints/2026-12-09-t5-authored-projection-closeout.md`; the foreign set is the two files named in section 12 | yes |
| The three closure blocks in section 6 are structurally complete | `Read` of this file, lines 84–133 → three fenced `behavioral-closure` blocks (84–99, 101–116, 118–133); each carries `verdict: inconclusive`, `result: skipped`, `interaction_touching: true`, the six `interaction_` fields, `interaction_evidence: mechanism` and a `receipt` | yes (structure; not a proof that any cited path ran) |
| All validation counts and timings (section 5) | the hand-off; the scratch record `t5/behavioral-closure.md` | no — carried; not re-run |
| The debate rubric and its outcome | the hand-off; `Read web/src/lib/msgText.ts:79-88`; the design note | yes, that those say so; the scores — no, not supplied |
| The blocked review, the two regression cases, the gate refusal | the hand-off | no — carried |
| The waiver of the in-flight guard | the hand-off | no — carried |
| The prevalence command | the hand-off | no — carried; its text is not in this record |

## Findings

- **The 148-of-148 probe does not bind to the committed tree.**: it ran on the projection bytes before the role gate, on a tree that was never committed as such. The role gate cannot alter a user row's DOM (carried), but the gesture evidence is of earlier bytes; the committed pin, added in `a7905184`, is Chromium only. source=`Read tmp/agent-runs/coord-step-hierarchy/t5/behavioral-closure.md` and the hand-off, confidence=high, type=fact
- **`ux.spec.ts:78` fails on a tree without T5 too.**: the build's control, built from `git archive HEAD` without the slice, failed the same test once in four runs; the slice tree twice in six. Not reproduced here. source=the same scratch record, confidence=medium (carried, not re-run), type=inference
- **Fixing follow-up 5 means changing a pin.**: the empty Copy write on an assistant row is asserted by `ChatViewAssistantRun.test.tsx:335`, so hiding Copy on assistant rows without text would turn that characterization red. source=`Read` on the test, confidence=high, type=fact
- **The landed design departs from the brief's S4 policy.**: S4 keeps raw Copy, Retry and export raw (`brief.md:134`); the landed design projects Copy and Retry on user rows and keeps Inspect, export and fork raw. The approved plan, not the brief, is the authority that was adopted (carried). source=`Read brief.md:131-137` and the design note's Actions section, confidence=medium, type=inference
- **No T5 checkpoint exists in session memory.**: the session's `memory/checkpoints/` ends at the P4 checkpoint of 2026-12-08, so the T5 facts rest on the hand-off and uncommitted scratch. If the scratch is removed before this record is read again, the probe, the parity tally and the in-flight evidence survive only as summarized here. source=`ls` on the directory, confidence=high, type=fact
- **The design note's Follow-ups list carries a third question the hand-off does not**: whether export and the session-title suggestion should also skip flagged user text. It is not a ledger item; it is named in sections 7 and 10 for the coordinator to decide. source=`Read` on the design note, confidence=high, type=fact
- **"Add item 7 to its Limits" became a sixth bullet.**: the Limits list is unnumbered and had five bullets; the hand-off's item 7, the in-flight window, is the sixth. source=`Read docs/ai/chat-authored-projection.md:182-199` before the edit, confidence=high, type=fact
- **The `:228-236` locator holds at the HEAD blob only.**: another session's uncommitted copy of `docs/ai/chat-activity-grouping.md` has the passage six lines lower (`:235-236`). The ledger row binds the locator to `a7905184`. source=`git blame -L 224,240 HEAD` and the working-tree grep, confidence=high, type=fact
- **A read-only `git tag --contains` is denied.**: shell-guard's `git-mutation-bypass` rule matches the verb name. The deny was honoured and the tag claim was narrowed to decoration. source=the deny message in this session, confidence=high, type=fact
- **The navigator test's drift is three references at two sites.**: `:297` carries two (`~L958`, `~L1413`) and `:493` one (`L1559-1562`); the header's `jumpToMsg` line (`:18-19`) describes a smooth scroll that the e-ink test at `:463` shows is conditional. Whether the three `ChatView.tsx` line numbers are still right was not checked. source=`grep` and `Read`, confidence=high, type=fact
- **The new rows repeat what the hand-off says about validation.**: the web unit count moved 4185 → 4189 between the wording-decision tree and the final bytes; not reconciled beyond that. source=the hand-off and the scratch record, confidence=medium, type=inference

## Contradictions

- **Hand-off vs file, "item 7"** — the design note's Limits list is unnumbered and had five bullets (Findings). Recorded as the sixth bullet.
- **Hand-off vs tree, `:228-236`** — the locator holds at the `a7905184` blob; the working-tree copy, dirty from another session, has the passage six lines lower. Bound to the commit in the ledger row.
- **Hand-off vs scratch, the probe's bytes** — the "seed-gated probe Chromium + Firefox 148/148" was taken before the role gate, on bytes that were never committed as such. Recorded in section 5 and in the first and third closure blocks' tree fields.
- **Earlier records vs tree, "T5 not started"** — the 2026-12-08 record (lines 42 and 158) and the `P1-WEB-067` row say T5 was split out or not started. Both were true when written. `P2-WEB-061` item 17 is corrected here; the earlier record and the `P1-WEB-067` row are left as written, as dated observations.
- **Brief vs landed design** — S3 and S4 were not built as framed (Findings). The approved plan governs.
- **Process tension, flagged for the coordinator** — the `backlog` skill's drain-first rule files follow-ups as transport cards under `.local/coordinator/tasks/` first and promotes them only on a boundary and with a Definition of Ready. `P2-WEB-062` was written straight into the ledger on the coordinator's instruction, as `P2-WEB-061` and `P2-HARNESS-003` were before it. The boundary relied on is must-survive-session. The Definition of Ready is only partly met: each item has a trigger and a file scope, but no validation plan, and the triggers of items 3, 5 and 10 are this record's proposal. Both the row and this section say so; no transport card was written.
- **Scope, flagged for the coordinator** — the design note's third follow-up (export and the title suggestion) is not in the ledger (Findings).
- **Tooling** — one deny fired (`git tag --contains`); it was not worked around, and the tag claim is stated as decoration only.
- **No contradiction detected** between the three commit subjects and file counts and the hand-off's table; between the hand-off's description of the commits and the commit bodies; between the writer table and the local snapshot (27 sites); or between the operator's four orders and what the lane did.
