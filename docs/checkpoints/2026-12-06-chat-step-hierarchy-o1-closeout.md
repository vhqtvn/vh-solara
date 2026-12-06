# Chat Step UI hierarchy (O1 lean) — delivery record and closeout — 2026-12-06

Date: 2026-12-06
Scope: Durable record of the chat Step UI hierarchy delivery — direction O1 lean: keep the row/box rhythm, demote Step accounting, give the assistant's prose an explicit landmark — landed on `main` as five commits `6df04fd`, `14c16e3`, `8368c0f`, `08f46cc`, `e8dfc33`.
HEAD at writing: `e8dfc33749070353883203d9c66d2a19e2f23563` (`main`; clean working tree before this record was written).
Plan and session: plan `2026-12-04T22-27-42-chat-hierarchy-o1` (approved, adopted); session `coord-step-hierarchy`.
Task-status rows: `P1-WEB-066` (done), `P2-WEB-060` (todo), `P2-HARNESS-002` (todo) in `docs/planning/backlog.md`. The backlog is the task-status source of truth; this file is the closeout record those rows point at.
Written by: the `build` agent acting in the `docs-steward` role. The `docs-steward` agent could not start because its configured model `vhllm/gpt-latest-balanced:free4` was not found (`P2-HARNESS-002`).

Note on evidence tiers. In the Verification table, **verified** rows were re-derived in this session, read-only, against `e8dfc33`. **Carried** rows rest on the build reports and commit-gate receipts recorded in the session memory under `.opencode/state/sessions/coord-step-hierarchy/` (live runtime state, not durable). No test, build or browser run was repeated when this record was first written; it was docs-only.

Amendment, 2026-12-06 (reviewer points on this record; operator-approved; working tree `055a9c8` plus this amendment). Four changes: the Go-lane wording in section 5 and in the `P1-WEB-066` row; the perceptual-outcome row of the Verification table, now yes/no; the landmark declaration in section 6, now resting on a real-page observation made for this amendment (the one browser run in this record); and the wording of the `researches/AGENTS.md` note on reading an upstream checkout.

The design itself is `docs/ai/chat-activity-grouping.md` (inside the feature commits: ARG-6 one visible wording, ARG-15 the tooltip rule, the label-column invariant, the landmark rule) and stays the authority for the model.

---

## 1. Goal

Make the chat transcript's Step UI coherent. After the assistant-run grouping (`2add3e3`, `P1-WEB-065`) a logical turn read as one Assistant block, but its inside was still flat: the Step markers drew boxes as heavy as the rows they account for, so Step accounting competed with the assistant's prose, and prose that followed tool activity started flush under the last Thinking row, reading as one more line of the step.

Direction O1 lean, three aims: keep the row/box rhythm, demote the Step accounting, and give the assistant's prose an explicit landmark. Plan slices: S0b (mock seed), S1 (wording + tooltip), S2 (quiet bookends + one label column), S3a (the prose landmark), then a final tidy slice. S3b was dropped by operator decision (section 3).

## 2. What landed

All on `main`, in this order. Full SHAs: `6df04fd804c6856923db18015680c063cb97b1ab`, `14c16e39fec31a1686aafb70b47b4f525101a848`, `8368c0fd6c1a29df4a0ef98c41f762c2a5a08352`, `08f46cc2b64af7c3836c28d63a3752f88108b4c3`, `e8dfc33749070353883203d9c66d2a19e2f23563`.

| Commit | Date (+0700) | Slice | Files | What it does |
|---|---|---|---|---|
| `6df04fd` | 2026-12-05 12:23 | S0b | 2, +727 | `fixtures: add opt-in step-hierarchy seed for chat Step UI captures`. Session `stephier` in the fake OpenCode fixture, behind `VH_FIXTURE_STEP_HIERARCHY=1`; absent by default, so the default fixture output is unchanged. |
| `14c16e3` | 2026-12-05 12:58 | S1 | 7, +444/−64 | `web: unify step finish chip wording and add a message-scoped tooltip`. |
| `8368c0f` | 2026-12-05 16:16 | S2 | 3, +127/−4 | `web: quiet the step bookends and align activity labels`. CSS-only in `Part.module.css`. |
| `08f46cc` | 2026-12-05 18:53 | S3a | 4, +364/−21 | `web: label the assistant's prose with a Response caption`. |
| `e8dfc33` | 2026-12-06 09:39 | tidy | 5, +337/−47 | `web: harden the prose landmark against blank and synthetic text`. |

What a user sees, per slice:

- **S0b — mock seed.** Six turns in session `stephier` cover the step-marker shapes the transcript can render: a boxed multi-step run followed by an inline step with prose, a row with two step pairs, a plain step-start / text / step-finish answer, and prose interleaved with tool rows inside one step. Flag `VH_FIXTURE_STEP_HIERARCHY=1`.
- **S1 — one wording, one tooltip.** Every row shape's finish chip reads `… · elapsed Xs` when settled and `… · running` in flight; the `round` prefix is retired. The elapsed tail carries the app's own tooltip (`data-tip`), reading `message elapsed` / `message running`, so the scope of the figure is stated without adding characters to the chip. An empty `title=""` on the tail is meant to block the marker's native tooltip there; the marker root keeps its `title`. No CSS, no header change, no run totals.
- **S2 — quiet bookends, one label column.** Step start/finish markers lose their border and their stretch and drop to 11px captions, so a step reads as accounting around its rows rather than as a bar. Thinking, tool names and Step labels start on one column inside the Activity rail; `.tool-spin { margin-inline: -1.5px; }` keeps a running tool's name in that column. The rail, the row order, the disclosure and every marker hook are unchanged; only layout properties are used. Measured effect (carried, S2 build report `geometry.json`): Thinking label 26 → 40, tool 40, Step 25 → 40; boxed step-start 289/289 → 77.64/289; border 1px → 0.
- **S3a — the landmark.** One inert `Response` caption per row, before the row's first prose, when the row is a continuation row or an Activity group precedes the prose in the row. The caption is a sibling, never a wrapper: group membership, item keys and order are unchanged, and the decision looks backward only, so appending parts never flips it.
- **Tidy — hardening.** The landmark skips `synthetic` text parts and blank text parts that are no longer the row's newest text part; a part that never filled hands the caption over once, when the next text part is born; the newest text part is never stepped over. `user-select: none` (with the Safari prefix) on the caption. Docs corrections in `docs/ai/chat-activity-grouping.md`; one stale comment in `pkg/fixtures/opencode_step_hierarchy_test.go`.

Not pushed at writing: the local `origin/main` ref is `5997f57` and `git merge-base e8dfc33 origin/main` is `5997f57…`. Push is the operator's call (`make push-checked`). No tag, no PR. Five other commits sit between them on `main` — `0f9da76`, `a660157`, `39cb7f9`, `5124071`, `4db6b5c`, theme and status-token work; the session checkpoints attribute the first two to another session.

## 3. Decisions

Operator decisions (carried from the session checkpoints):

- S1: visible wording `elapsed` / `running`, no `round`; the tooltip is the app's custom tooltip (`data-tip`), not native `title`; no no-wrap bucket; no `tabindex` / screen-reader reach for the tail tooltip (it would cost a tab stop per Step chip).
- S3a: caption wording `Response`; one caption per row.
- **S3b (head weight 650) dropped**: a rendering no-op on this host, because the UI font has only Regular and Bold.
- Each slice was approved at an operator gate with "commit" or "go".

Debate verdicts (carried, S2 gate, read-only debate; all three in favour of the shipped state): inline chips stay borderless (high); **the 20 px offset between the rail's content column and outside-rail rows stays** (medium); the `.tool-spin` rule is kept (high).

Not adopted: a caption for every prose after tools (parked, `P2-WEB-060` item 9).

## 4. Perceptual outcome

The operator judged BEFORE and AFTER crops on the mock seed at 390 px and desktop, and approved each slice with "commit" or "go". No explicit statement of "easier to recognize" was recorded, so the outcome is recorded as **operator-accepted, not measured**.

## 5. Validation (full vs targeted)

Every row below is **carried**: commands were run by the build agents on the slice bytes named, before the slice was committed. Nothing was re-run for this record.

| Scope | Bytes the run is bound to | Full | Targeted |
|---|---|---|---|
| S0b | S0b slice bytes | — | `gofmt -l pkg/fixtures` clean; `go build ./...`; `go test ./pkg/fixtures/...`, `./tests/e2e/` and `./pkg/aggregator/`; targeted `assistant-run.spec.ts` |
| S1 | HEAD `e2279fd8` + the S1 slice (sha256 `041ce78b…`), landed as `14c16e3` | typecheck; web unit (287 files / 3993 passed / 1 skip at the gate, per the session checkpoint) | `assistant-run.spec.ts` 6 passed, including a real `hover()` that asserts the app tooltip bubble shows `message elapsed`; 6 passed again with `--repeat-each=6` |
| S2 | S2 slice bytes, landed as `8368c0f` | typecheck; web unit (287 files / 3993 passed / 1 skip) | `assistant-run.spec.ts` 6 passed; `eink-surfaces.spec.ts` + `smoke.spec.ts` 21 passed |
| S3a | S3a slice bytes, landed as `08f46cc` | typecheck; web unit (4019 passed at the time) | `assistant-run.spec.ts` 6 passed; nine new jsdom cases |
| Earlier bytes of the final slice (before four comment and docs edits) | earlier bytes of that slice, not the committed `e8dfc33` tree | — | `gofmt -l pkg/fixtures` clean; `go test -count=1 ./pkg/fixtures/...` ok; targeted `assistant-run.spec.ts` 6 passed on the default fixture |
| **Final tree** | **the `e8dfc33` bytes** | **typecheck full, clean; web unit full, 288 files, 4025 passed, 1 pre-existing skip** (`describe.skip` in `PartRenderContract.test.tsx`) | targeted `vitest -t "prose landmark"` 15 passed; forbidden-pattern grep on `MessageParts.module.css`, no match |

- **Never run on the `e8dfc33` tree:** the full Playwright e2e lane, the host-web lanes, the soak and multiproject lanes, and every Go lane. **Go after S0b:** the only Go checks recorded are `gofmt -l pkg/fixtures` and `go test -count=1 ./pkg/fixtures/...`, and they ran on earlier bytes of the final slice (before its four comment and docs edits), not on the committed tree — so no Go result is bound to the final tree. Every browser run was headless Chromium (plus Firefox for the S2/S3 captures). Nothing was observed about GPU heat.
- **Reviewers re-ran nothing.** No validation command was re-run by any commit reviewer; the approvals rest on the build agents' reported results plus the gate's tree-hash binding.
- **B1 — full verification: partial.** Full runs exist only for the typecheck and the web unit lane, on the `e8dfc33` bytes. Lane 6 was targeted only; lanes 1–4 and 7–10 were not run on the final tree.
- **B2 — clean transition state.** The working tree was clean at `e8dfc33` before this record was written. The gate binds each approval to a tree hash (carried); the session checkpoints record reviewed tree == committed tree explicitly for S2 (`c8d301d6…`) and S3a (`42668ac6…`), and exactly the nine intended files for S0b + S1. The tidy slice's gate receipt is not among this record's sources. This record adds three files by design; the coordinator commits them.
- **A — declared-scope coverage.** S0b, S1, S2, S3a and the tidy slice: landed. S3b: excluded by operator decision. The 20 px rail offset: kept by debate verdict. The e2e spec for the landmark and the `Part.module.css` comment fix were explicit non-goals of the tidy slice and are `P2-WEB-060` items 2 and 6.

## 6. Behavioral closure

Five declarations. Each is a declaration of crux consistency, not a proof that the cited path ran; the command receipts are carried from the build reports named in section 5, with one exception added by the 2026-12-06 amendment: the landmark receipt was observed on the real page, and its limits stand under its block.

```behavioral-closure
verdict: proven
result: proven
path: MessageParts.proseLandmarkId -> the rendered [data-prose-landmark] caption before a row's first labelled prose (web/src/components/chat/MessageParts.tsx)
verifier: the real page for fixture session `stephier`, read from the DOM in headless Chromium — the per-row landmark probe (default theme) and a supplement reading the caption's layout rect and computed `user-select` (default theme and e-ink profile); in jsdom, the targeted vitest landmark cases (describe "assistant run — prose landmark (S3a, ARG-17)" in web/tests/unit/ChatViewAssistantRun.test.tsx) and the full web unit lane
command: server — `vh-agent-harness exec python3 .opencode/skills/bgshell-job/scripts/bgshell_job.py launch --session chat-hierarchy-o1 --job fx-flagged-final-probe --env VH_FIXTURE_STEP_HIERARCHY=1 --env VH_FIXTURE_ADDR=127.0.0.1:8096 --lines 40 -- bash tmp/agent-runs/chat-hierarchy-o1/fx-flagged.sh` (which runs `web/scripts/fixture-web.sh`, building the SPA from the working tree); probes — `vh-agent-harness exec bash tmp/agent-runs/chat-hierarchy-o1/final-probe/landmark-table.sh` (the existing `s3a/landmark-table.mjs`, desktop context; exit 0, prints `match`) and `vh-agent-harness exec bash -c 'BASE=http://127.0.0.1:8096 node tmp/agent-runs/chat-hierarchy-o1/final-probe/landmark-select.mjs'` (exit 0, prints `match` in both profiles); frame — `vh-agent-harness exec bash tmp/agent-runs/chat-hierarchy-o1/final-probe/frame-a.sh` (the existing `shoot.mjs`, phone viewport); jsdom, carried — `vitest -t "prose landmark"` and `npm --prefix web run test:unit`
interaction_touching: false
receipt: observed 2026-12-06 (04:56–05:01 UTC) on the real page — headless Chromium 158.0.8127.18, the SPA built from the working tree, mock seed `VH_FIXTURE_STEP_HIERARCHY=1`, desktop 1280×900 context — at `git rev-parse HEAD` → `055a9c82a9daa97855e80c4cc433cf90fe0c4452` (`main`; `git diff --stat e8dfc33 HEAD` lists only the three record files, so `web/` and `pkg/` carry the `e8dfc33` bytes; `git status --porcelain` and `git diff HEAD -- web pkg` were empty at capture); sha256 `129392741f762e0a87dd101cf3cee12072cd19f191a6c0c29aa116b77533b7b3` for `web/src/components/chat/MessageParts.tsx` and `45a9944e5f8a238a7fd62d071e5f9ed59fc93a8c925bb13a6058f43394c30cb3` for `web/src/components/chat/MessageParts.module.css`. Per assistant row of session `stephier` (`.msg-parts` child sequence; `LM` = `[data-prose-landmark]`): run A rows 1–4 (`sha1`–`sha4`) `activity`, no landmark; run A row 5 (`sha5`) `step-start > reasoning > LM > text > step-finish`; run B (`shb1`) `activity`, none; run C (`shc1`) `step-start > text > step-finish`, none; run D (`shd1`) `activity > LM > text > step-finish`; run E (`she1`) `step-start > reasoning > text > activity > text > activity > text > step-finish`, none; run E′ (`she2`) `activity > LM > text > activity > text > step-finish`. Each of the three captions reads `Response`, is `aria-hidden="true"`, sits immediately before its row's first prose, is laid out (rect 859×17 CSS px) and is the element painted at its own centre; computed `user-select` is `none` (with `-webkit-user-select: none`) in the default theme (`theme-dark`, colour `rgb(139, 147, 163)`, 11px) and in the e-ink profile (`theme-eink`, colour `rgb(85, 85, 85)`, 11px). The probe script, its JSON and the frame are uncommitted scratch under `tmp/agent-runs/chat-hierarchy-o1/` and will be deleted; this text is the receipt. The jsdom results are carried from the build reports: targeted 15 passed; web unit full 288 files, 4025 passed, 1 pre-existing skip.
```

The landmark receipt was added by the 2026-12-06 amendment; the declaration's `verdict` and `result` are unchanged, and its evidence is no longer carried only. What the receipt does not cover: the environment is headless Chromium on the mock seed, not the operator's device or browser; the DOM reads ran in a desktop context only; they show that the caption is rendered and laid out, not that a person notices it. The one phone frame (390×844 CSS px at dpr 3, run A, aligned on the last boxed step start) was described in a single perception pass: the caption `RESPONSE` sits directly under the `Thinking · 41 s` row and directly above the prose that opens "The audit is done: four steps, twelve tool calls, and one real defect.", the row labels share one left column, and the caption and the prose start further left, flush with the group's guide line; that description rests on one native view of a scaled rendering, because the orchestrated image-analysis calls failed (HTTP 401). Nothing here performs a selection-copy or judges e-ink legibility; those two declarations below are unchanged.

```behavioral-closure
verdict: proven
result: proven
path: pointer hover on the elapsed tail of a Step finish chip -> the app's .tooltip[role=tooltip] bubble appears with `message elapsed` (data-tip tail in web/src/components/Part.tsx)
verifier: web/tests/e2e/assistant-run.spec.ts — expectTailTipOnHover, a real Playwright hover()
command: cd web && npx playwright test tests/e2e/assistant-run.spec.ts (targeted, default fixture, default desktop context)
interaction_touching: true
interaction_action: pointer moves onto the elapsed tail (Playwright locator.hover(), a real mouse move through the browser's input pipeline)
interaction_target: the app's .tooltip[role=tooltip] bubble appears with `message elapsed`
interaction_environment: headless Chromium 158 driven by Playwright's real input events in the default desktop context, SPA built and served by web/scripts/fixture-web.sh on the default fixture (not jsdom, no mocked event model, not the operator's device)
interaction_verifier: the targeted assistant-run.spec.ts run, including expectTailTipOnHover
interaction_outcome: the bubble is visible, centred on the tail within 2 px, 6 px below the chip or flipped above, and disappears on pointer-out
interaction_tree: HEAD e2279fd8 plus the S1 slice, sha256 041ce78b… (landed as commit 14c16e39fec31a1686aafb70b47b4f525101a848)
interaction_evidence: outcome
receipt: carried, not re-run for this record — 6 passed, and 6 passed with --repeat-each=6
```

The hover receipt is **structural completeness only**. The gate checks that the receipt is present and internally consistent; it does not verify that the event reached the handler in the real runtime. What the receipt does not cover: the environment is headless (no physical display or GPU); the hover assertion runs in the default desktop context only (the mobile describe has no hover assertion); it is not the operator's device or browser.

```behavioral-closure
verdict: inconclusive
result: not-demonstrable
path: title="" on the elapsed tail -> the browser's native tooltip does not appear over the tail (only the app's data-tip bubble shows)
verifier: none available in a headless seam; needs a headed check on the operator's desktop (swaywm)
command: n/a (headless browsers do not render browser-native tooltip UI)
interaction_touching: true
interaction_action: pointer moves onto the elapsed tail of a Step finish chip (a real mouse hover)
interaction_target: no browser-native tooltip appears over the tail; only the app's bubble is visible
interaction_environment: not exercised — headless Chromium 158 (Playwright) renders no browser-native tooltip UI; the check needs a headed browser on the operator's swaywm desktop
interaction_verifier: none headless; operator headed check — hover an elapsed tail on swaywm and confirm that only the app bubble shows
interaction_outcome: not observed — the absence of the native tooltip was not observed in any real environment
interaction_tree: e8dfc33749070353883203d9c66d2a19e2f23563
interaction_evidence: mechanism
receipt: structural only — title="" on the tail is asserted in the unit suite and in the S1 DOM probe (tooltip-dom.json, uncommitted scratch); no real-environment outcome observed
```

```behavioral-closure
verdict: inconclusive
result: skipped
path: user-select: none on the Response caption -> a selection-copy across a caption does not pick up the word
verifier: none — no real selection was exercised
command: n/a (the property is set by construction; no test performs a selection)
interaction_touching: true
interaction_action: a drag-selection across a caption and the prose under it, then copy
interaction_target: the copied text excludes the word "Response"
interaction_environment: not exercised — jsdom has no selection or clipboard, and no real browser selection was performed
interaction_verifier: none — needs a real drag-selection and paste in a real browser
interaction_outcome: not observed
interaction_tree: e8dfc33749070353883203d9c66d2a19e2f23563
interaction_evidence: mechanism
receipt: by construction only (the caption rule in web/src/components/chat/MessageParts.module.css, landed in e8dfc33); untested
```

```behavioral-closure
verdict: inconclusive
result: skipped
path: the caption's layout and type properties in the e-ink profile -> the caption stays legible under e-ink
verifier: none — an e-ink crop exists in the scratch captures but was not viewed
command: n/a (by construction: layout and type properties plus the --fg-dim colour; no e-ink render was judged)
interaction_touching: false
receipt: by construction only; the e-ink crop sits under tmp/agent-runs/chat-hierarchy-o1/ (uncommitted scratch) and was not viewed
```

Reading of the five: the landmark path is `proven` on the real-page receipt added by the 2026-12-06 amendment (and on the carried jsdom receipts), and the tooltip hover path is `proven` on a carried receipt; native-tooltip suppression is `not-demonstrable` and routes to the operator (section 9, item 4); the selection-copy exclusion and e-ink legibility were still not observed as outcomes — the amendment's probe saw only their mechanism (computed `user-select: none` and a laid-out caption in both profiles) — and they must not be cited as verified until observed for real.

No ```decision-record block is declared: this plan ran under the plan system, with no card under `.local/coordinator/tasks/`, so there are no card decision items to carry. The operator decisions are in section 3.

## 7. Known limits

Kept on purpose or judged by the operator for later; none is a defect by itself.

- **Landmark, one per row.** A settled row whose only text part is blank keeps its caption over nothing. A run whose first prose follows only a lone inline Thinking stays unlabelled (mock run E). A second prose in the same row is not labelled.
- **Stale or narrow wording, left in place** (line numbers at `e8dfc33`). `docs/ai/chat-activity-grouping.md:238` and the mirrored comment at `web/src/components/chat/MessageParts.tsx:227-229` say `tool → text → tool → text` labels its first text alone, which is no longer universally true. `MessageParts.tsx:211-215` lacks the v1.19.6 caveat. The test header at `web/tests/unit/ChatViewAssistantRun.test.tsx:1287-1291` has the same absolute lead. Comment nit at `web/src/components/Part.module.css:85-91` (a Step label was 1 px left of Thinking, not 14 px).
- **Tooltip reach.** The tail tooltip is not reachable by Tab or assistive tech (operator decision at the S1 gate).
- **Tooltip lifetime.** The bubble keeps its text after the row settles until pointer-out (existing `Tooltip` behaviour, newly reachable).
- **`synthetic` skip.** Defensive: it rests on OpenCode snapshot v1.18.14, where the flag is set only on user messages; writer sites at v1.19.6 are unverified.
- **S2 visual properties have no automated pin.** Borderless, shrink-to-content, 11px, `.tool-spin` and the inline label column are not asserted; `expectOneLabelColumn` can pass vacuously when rects are all 0.
- **No e2e spec renders the landmark.** The `stephier` seed is flag-gated and the default Playwright fixture has no landmarked row.

## 8. Open follow-ups

Ledger pointers: `P2-WEB-060` (items 1–9) and `P2-HARNESS-002` (item 11) in `docs/planning/backlog.md`. Items 10 and 12 are recorded here only.

| # | Follow-up | Trigger | Ledger |
|---|---|---|---|
| 1 | S2 visual properties have no automated pin: borderless, shrink-to-content, 11px, `.tool-spin`, the inline label column; `expectOneLabelColumn` can pass vacuously when rects are all 0. | The next change to the step-marker rules in `web/src/components/Part.module.css`. | `P2-WEB-060` (1) |
| 2 | No e2e spec renders the landmark: the `stephier` seed is flag-gated and the default Playwright fixture has no landmarked row. | The next change to the landmark. | `P2-WEB-060` (2) |
| 3 | Selection-copy and e-ink claims are by construction only. | Before either is cited as verified. | `P2-WEB-060` (3) |
| 4 | The `synthetic` skip rests on OpenCode snapshot v1.18.14, where the flag is set only on user messages; writer sites at v1.19.6 are unverified. | A pin bump that touches `opencodeValidatedTag` in `pkg/opencode/db.go`. | `P2-WEB-060` (4); cross-ref `P2-AGG-013` |
| 5 | Known limits, operator-judged later: a settled row whose only text part is blank keeps its caption over nothing; a run whose first prose follows only a lone inline Thinking stays unlabelled (mock run E); a second prose in the same row is not labelled (one caption per row). | Operator judgement. | `P2-WEB-060` (5) |
| 6 | Stale or narrow wording left in place (the four locators in section 7). | The next touch of each file. | `P2-WEB-060` (6) |
| 7 | Smaller code follow-ups: `stepLabelFor` / `stepTailFor` duplicate the carrier/tail derivation; the degraded branch of `splitTail` is untested; the seed identity guard is weak (it normalises timestamps per seed); absent-by-default pins only the empty string; the tooltip bubble keeps its text after the row settles until pointer-out. | Not supplied; the row uses the next touch of the file each item sits in. | `P2-WEB-060` (7) |
| 8 | Out-of-scope traits seen in the frames: phone top-bar tab labels collide (Chat + context ring + Changes); a collapsed Activity leaves stacked per-row action-button rows; a stale "↓ Latest" pill at the tail; synthetic user-side text parts render as prose where upstream hides them; the marker root keeps a native `title` while the app uses `data-tip`. | Not supplied; the row uses the next change to the surface each trait sits on. | `P2-WEB-060` (8) |
| 9 | Parked ideas: at very narrow widths replace the elapsed word with an icon; a caption for every prose after tools (not adopted). | Operator request. | `P2-WEB-060` (9) |
| 10 | Capture reproducibility: the capture scripts were scratch and are not committed (section 11). | — | this file |
| 11 | Review infrastructure (section 10): `commit-reviewer-a` failed on provider auth twice; the `docs-steward` model was not found. | The next `docs-steward` dispatch. | `P2-HARNESS-002` |
| 12 | Operator to do (section 9). | — | this file |

## 9. What the operator still has to do

1. **Land these records** through the committer. The ledger commits alone (rule O1): `docs/planning/backlog.md` by itself, then `docs/checkpoints/2026-12-06-chat-step-hierarchy-o1-closeout.md` with `researches/AGENTS.md`.
2. **Decide on `/backlog-cleanup`.** With `P1-WEB-066` the ledger holds 13 `done` rows against the 12-row main limit, so `normalize-backlog.js --check` now reports `Backlog cleanup required`. The normalizer was not run in write mode (outside this record's file scope). `--check` reports 3 pending files: `docs/planning/backlog.md`, `docs/planning/archive/backlog-archive-2026-q4.md` and `docs/planning/archive/index.md`. It is a two-commit transaction — backlog-only, then the two archive companions — and the normalizer must be run by `build` or operator host-side before the committer lands it.
3. **Rebuild and restart the live instance** to see the result.
4. **On swaywm, hover an elapsed tail and confirm that only the app bubble shows.** This closes declaration 3 (native-tooltip suppression), which is `not-demonstrable` headless.
5. **Fix the `docs-steward` model configuration** (`P2-HARNESS-002`).
6. **Push** is the operator's call (`make push-checked`); the five commits are local only at writing.
7. **Before citing the selection-copy exclusion or the e-ink legibility as verified**, check it for real: a drag-selection and paste across a caption; a look at the e-ink profile. Both are `skipped` in section 6.
8. **Scratch.** `tmp/agent-runs/chat-hierarchy-o1/` (capture scripts, frames) is still present and uncommitted; the task contract removes it only after the operator has looked.

## 10. Review infrastructure

- Commit-review seat `commit-reviewer-a` (model group `ollama-cloud/inkling-2-small`) failed on provider auth twice and blocked one commit until the operator fixed it. Operator-fixed; recorded for history.
- The `docs-steward` agent could not start because its configured model `vhllm/gpt-latest-balanced:free4` was not found, so this record was written by the `build` agent in that role (`P2-HARNESS-002`).
- Per slice (carried from the session checkpoints): S0b, S1, S2 and S3a were each approved by the commit-reviewer cascade, tier `free`, four leaves, no blocker (S3a risk `moderate`). The reviewer cascade is claim-only: it cannot re-run validation, and hash binding is not established by reviewers.

## 11. Capture reproducibility

The capture scripts were scratch under `tmp/agent-runs/chat-hierarchy-o1/` and are not committed; the directory is still present at writing (for example `shoot-mock.sh`, `shoot-fixture.sh`, `crop.mjs`, the `baseline/` frames). To reproduce the mock frames: run `web/scripts/fixture-web.sh` with `VH_FIXTURE_STEP_HIERARCHY=1` on a free private port and open `?session=stephier`.

## Verification

Commands ran in the session that wrote this record (2026-12-06), read-only, against the working tree at `e8dfc33` plus this record. Rows marked **amendment** come from the 2026-12-06 amendment session, read-only, against the working tree at `055a9c8` plus this amendment.

| Claim | Verifying command/output | Verified |
|-------|--------------------------|----------|
| The five commits are on `main`, in the stated order | `git log --oneline -14 main` → `e8dfc33`, `08f46cc`, `8368c0f`, `14c16e3`, `6df04fd` (interleaved with `0f9da76`, `a660157`, `39cb7f9`, `5124071`, `4db6b5c`); `git rev-parse --abbrev-ref HEAD` → `main` | yes |
| Full SHAs, subjects and per-commit file counts | `git show --stat --format='%H%n%s%n%b'` on the five → 2 / 7 / 3 / 4 / 5 files, +727, +444/−64, +127/−4, +364/−21, +337/−47 | yes |
| Commit dates | `git show -s --format='%h %ci %s'` → 2026-12-05 12:23:33, 12:58:14, 16:16:49, 18:53:40 and 2026-12-06 09:39:56 (+0700) | yes |
| Not pushed | `git log --oneline -1 origin/main` → `5997f57`; `git merge-base e8dfc33 origin/main` → `5997f57e7f3dd6a036d26920a64eff0099eb9a4c` (not `e8dfc33`) | yes (local remote-tracking ref; no fetch) |
| Clean tree before this record | `git status --porcelain` → empty; `git diff --stat -- docs/planning/backlog.md researches/AGENTS.md` → empty | yes |
| The landmark code and its hooks exist at `e8dfc33` | `proseLandmarkId` at `web/src/components/chat/MessageParts.tsx:241`; `data-prose-landmark` at `:330`; `[data-prose-landmark]` queried at `web/tests/unit/ChatViewAssistantRun.test.tsx:1295`; `describe("assistant run — prose landmark (S3a, ARG-17)")` at `:1294` | yes |
| The hover assertion exists | `expectTailTipOnHover` defined at `web/tests/e2e/assistant-run.spec.ts:193`, used at `:315`; `:314` notes the mobile describe has no hover assertion | yes |
| The follow-up locators exist | `stepLabelFor` at `MessageParts.tsx:173`, `stepTailFor` at `:192`; `splitTail` at `web/src/components/Part.tsx:422`; `opencodeValidatedTag = "opencode v1.18.14"` at `pkg/opencode/db.go:50` | yes |
| The seed is flag-gated and absent by default | `pkg/fixtures/opencode.go:763` reads `VH_FIXTURE_STEP_HIERARCHY`; session `stephier` at `:765`; default-off test at `pkg/fixtures/opencode_step_hierarchy_test.go:64-75` | yes |
| `.tool-spin` rule as recorded | `web/src/components/Part.module.css:99` → `.tool-spin { … margin-inline: -1.5px; }` | yes |
| The pre-existing unit skip | `web/tests/unit/PartRenderContract.test.tsx:167` → `describe.skip(` | yes |
| Stale-wording locators (two corrected against the hand-off) | `docs/ai/chat-activity-grouping.md:238-239` and `MessageParts.tsx:227-229` carry `tool → text → tool → text`; `MessageParts.tsx:211-215` has no v1.19.6 caveat; `ChatViewAssistantRun.test.tsx:1287-1291`; the `Part.module.css` comment at `:85-91` | yes |
| Final-tree validation: typecheck, web unit 288 / 4025 / 1, targeted 15, forbidden-pattern grep | build receipts carried in the coordinator hand-off (section 5) | no — carried; not re-run (docs-only slice) |
| Earlier-bytes Go and e2e results; per-slice S0b / S1 / S2 / S3a results | build reports carried in the session checkpoints `2026-12-05T06-01-19`, `2026-12-05T09-18-28`, `2026-12-05T11-57-13` and the coordinator hand-off | no — carried; not re-run |
| S1 tree binding `e2279fd8` + slice sha `041ce78b…`; hover 6 passed and 6 passed with `--repeat-each=6` | session checkpoint `2026-12-04T23-02-12` (HEAD, slice sha) and `2026-12-05T06-01-19` (hover receipts) | yes, that the records say so; the run itself is not re-run |
| The operator approved each slice (perceptual outcome: operator-accepted) | sections 3 and 4 — at each slice gate the operator's reply was "commit" or "go"; session checkpoint `2026-12-05T11-57-13` → operator reviewed five crops and answered "commit" | yes |
| The operator stated the result is easier to recognize (perceptual outcome: measured) | no such statement is on record and nothing was measured; section 4 records the outcome as operator-accepted, not measured | no — not stated, not measured |
| The landmark renders on the real page at the current tree — one caption on run A row 5, on run D and before the first prose of run E′, none on runs B, C and E; laid out; computed `user-select: none` in the default theme and the e-ink profile | **amendment**: the two probe commands in section 6, first declaration → both exit 0 and print `match`; per-row sequences and computed values are in that receipt | yes — headless Chromium, mock seed; the frame's description is one perception pass (limits under the block) |
| `docs-steward` model not found; `commit-reviewer-a` auth failures | coordinator hand-off; the 2026-12-05 checkpoint corroborates the seat and model group | no — not re-derived (outside this record's sources) |
| Capture scratch is present and uncommitted | `ls tmp/agent-runs/chat-hierarchy-o1` → scripts and `baseline/` present; `git status --porcelain` empty before this record | yes |
| The three new backlog rows are 7-cell and their IDs are unique across the ledger and the archive | `vh-agent-harness exec node .opencode/scripts/normalize-backlog.js --check` → `Backlog cleanup required.` with the summary printed (no `Expected 7 cells` and no `Duplicate task ID` error; both checks run before the summary): `Later: 25 active rows` (23 before), `Done kept in main backlog: 12`, `Pending file updates: 3 changed, 0 removed` | yes |
| The cleanup requirement is caused by the 12-row `Done` limit, not by a row-shape error | the same command before this record → `Done kept in main backlog: 12`, `Pending file updates: none`, exit 0; after it the summary files the 13th `done` row into the 2026 Q4 archive (9 → 10 done) | yes |
| This record changed only the three intended files, additively | `git status --porcelain` → ` M docs/planning/backlog.md`, ` M researches/AGENTS.md`, `?? docs/checkpoints/2026-12-06-chat-step-hierarchy-o1-closeout.md`; `git diff --numstat -- docs/planning/backlog.md` → `3 0` (three rows added, none rewritten); `git diff --stat` → `researches/AGENTS.md` +8 | yes |
| The guidance note's mechanism | `ls refs/opencode` lists `AGENTS.md` (directory listing only; no file under `refs/` was read); `researches/**/AGENTS.md` → only `researches/AGENTS.md`; reading `docs/coordination/CLOSEOUT_TEMPLATE.md` in this session attached `docs/coordination/AGENTS.md` | yes for the listing and the `researches/**` half; the `refs/**` attachment itself is inferred from the mechanism, not observed |

## Findings

- **Two hand-off locators were stale at `e8dfc33`.**: the mirrored `tool → text → tool → text` comment is at `web/src/components/chat/MessageParts.tsx:227-229` (hand-off: 236-238) and the `Part.module.css` comment nit is at L85-91 (hand-off: L81-87). Both are recorded at their verified positions. source=`Read` + `Grep` on the clean `e8dfc33` working tree, confidence=high, type=fact
- **The three new ledger IDs are free across the ledger and the archive.**: `P1-WEB-066`, `P2-WEB-060` and `P2-HARNESS-002` have no prior row. source=`Grep` with the pattern `P1-WEB-06[6-9]|P1-WEB-07|P2-WEB-06|P2-HARNESS-00` over `docs/planning` → only the `P2-HARNESS-001` row, confidence=high, type=fact
- **The S1 hover receipt is bound to a pre-commit tree.**: its binding is HEAD `e2279fd8` plus a working-tree slice digest, not a commit; the commit that landed those bytes is `14c16e3`. source=session checkpoint `2026-12-04T23-02-12`; `git log --oneline -14 main` shows `14c16e3` directly above `6df04fd`, whose parent is `e2279fd`, confidence=high, type=fact
- **`refs/` is not tracked.**: `git ls-files refs` → empty, so a citation into `refs/opencode/…` resolves only on a machine that holds the checkout. source=`git ls-files refs`, confidence=high, type=fact
- **The optional guidance note's premise holds for `refs/**` and needed correcting for `researches/**`.**: `refs/opencode/AGENTS.md` exists (directory listing only; no file under `refs/` was read), so a read there attaches the upstream's own contributor instructions by the same mechanism that attached `docs/coordination/AGENTS.md` to a read in this session. Under `researches/**` the only `AGENTS.md` is this repo's own convention doc, and nothing was attached when it was read. source=`ls refs/opencode`, `Glob researches/**/AGENTS.md`, `Read researches/AGENTS.md`, confidence=high for the `researches/**` half (observed), medium for the `refs/**` half (mechanism inferred, not observed here), type=inference
- **Review approvals are claim-only.**: no commit reviewer re-ran a validation command. source=coordinator hand-off and session checkpoint `2026-12-05T09-18-28`, confidence=high (carried), type=fact
- **The web unit count moved 3993 → 4019 → 4025 across the slices.**: different bytes at different times, with another session landing commits in between; not reconciled here. source=session checkpoints and the hand-off, confidence=medium, type=inference

## Contradictions

- **Hand-off vs tree locators** — two line references did not match `e8dfc33` (Findings, first item). Recorded at the verified positions; `P2-WEB-060` (6) carries the same.
- **Hand-off vs observation on injected instructions** — the hand-off says reads under `refs/opencode/**` and `researches/**` both attach the upstream repository's contributor instructions. For `researches/**` the attached file is this repo's own `researches/AGENTS.md` (a convention doc), not upstream instructions. The guidance note (amended 2026-12-06) now states only what was seen: the upstream checkout's own `AGENTS.md` attached to reads under `refs/opencode/**`, as two subagents reported, and this repo's own `researches/AGENTS.md` attached to reads under `researches/**`.
- **Two accounts of the `commit-reviewer-a` failures** — the hand-off: provider auth, twice, blocking one commit until the operator fixed it. The 2026-12-05 session checkpoint: the seat failed on its first attempt in both reviews of that day (a provider billing error) and single sanctioned retries succeeded. Which failures blocked which commit was not re-derived; both accounts are kept, in section 10 and in `P2-HARNESS-002`.
- **Process tension, flagged for the coordinator** — the `backlog` skill's drain-first rule files follow-ups as transport cards under `.local/coordinator/tasks/` first and promotes them only on a boundary and with a Definition of Ready. The follow-ups were written straight into backlog row `P2-WEB-060` on the coordinator's instruction, as `P2-WEB-059` was for `P1-WEB-065`. The boundary relied on is must-survive-session: the plan's session is closing and its memory is live runtime state. The Definition of Ready is only partly met: each item has a trigger and file scope, but no validation plan was supplied (the row says so). No transport card was written in this slice; the coordinator can still file one.
- **Ledger drift, not fixed here** — with `P1-WEB-066` the ledger holds 13 `done` rows against the 12-row main limit, so `normalize-backlog.js --check` now reports `Backlog cleanup required`. It needs a separately authorized `/backlog-cleanup` (three pending files: the ledger, `docs/planning/archive/backlog-archive-2026-q4.md` and `docs/planning/archive/index.md`); the normalizer was not run in write mode.
- **No contradiction detected** between the five commit subjects and file counts, the plan's slice list, and the session checkpoints' commit records.
