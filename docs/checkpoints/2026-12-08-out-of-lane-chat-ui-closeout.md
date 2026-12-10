# Out-of-lane chat UI traits — delivery record and closeout — 2026-12-08

Date: 2026-12-08
Scope: Durable record of the "out-of-lane chat UI traits" lane — the five traits T1–T5 that the chat Step UI hierarchy frames left open (`P2-WEB-060` item 8) and that the solution brief `tmp/agent-runs/coord-step-hierarchy/brief.md` separated into width budgeting (T1), deliberate hierarchy (T2, T4), reading intent versus geometry (T3) and text provenance (T5) — landed on `main` as five commits `7d40ae3`, `4dd05416`, `c954b331`, `e880cb35`, `33a02bd9`.
HEAD at writing: `0ad6a10f1208c1104a12bb73de489c4f1fad7971` (`main`). The working tree was not clean before this record was written: another session's `host-web/*` edits and a parallel build's edits under `tests/e2e/` (section 13).
Plans and session: plan `2026-12-07T08-10-00-chat-out-of-lane-s1-s2` (approved; S1 header budget measured and escalated to sibling CSS, S2 Latest pill) and plan `2026-12-07T18-14-13-header-o5` (approved; compact header tier, commit 1 of 2); session `coord-step-hierarchy`. Both plan files are under `.opencode/state/sessions/coord-step-hierarchy/plans/`.
Task-status rows: `P1-WEB-067` (done), `P2-WEB-061` (todo) and `P2-HARNESS-003` (todo) in `docs/planning/backlog.md`. The backlog is the task-status source of truth; this file is the closeout record those rows point at.
Written by: the `build` agent acting in the `docs-steward` role, as the 2026-12-06 record was. The `docs-steward` model configuration is still open (`P2-HARNESS-002`).

Note on evidence tiers. In the Verification table, **verified** rows were re-derived in this session, read-only, against `0ad6a10`. **Carried** rows rest on the coordinator hand-off and the session checkpoints under `.opencode/state/sessions/coord-step-hierarchy/memory/checkpoints/` (live runtime state, not durable). No test, build or browser run was repeated when this record was written. The commands that ran were read-only inspection (git log, show, blame, status; grep; ls) and the backlog normalizer (section 13).

The design authority for the transcript stays `docs/ai/chat-activity-grouping.md`. The compact-tier rules were added to `docs/ai/web-css-architecture.md` inside the header commits.

---

## 1. Goal

The Step UI hierarchy lane (`P1-WEB-066`) ended with five traits seen in its frames and left outside its scope: T1, phone top-bar tab labels collide (Chat + context ring + Changes); T2, a collapsed Activity leaves stacked per-row action-button rows; T3, a stale "↓ Latest" pill at the tail; T4, the 20 px offset between the rail's content column and outside-rail rows; T5, synthetic user-side text parts render as prose where upstream hides them.

The brief's reading, carried unchanged: these are not one root cause. T1 is width budgeting; T2 and T4 are deliberate hierarchy; T3 is reading intent versus geometry; T5 is text provenance. It recommended characterizing T1 and then shipping the smallest header fix (S1), characterizing T3 with zero code as a valid outcome (S2), leaving T2 and T4, and taking T5 to a presentation-policy brief (S3, S4).

## 2. What landed

All on `main`, in this order, each through the gated commit with an approving review (carried). Full SHAs: `7d40ae3bfb3e770e57803456934e17605299d8e0`, `4dd05416688786a9d610dacffbbf91274d293061`, `c954b33140dd47b501f1d082420c3f979f980c7b`, `e880cb353eb2704ba844f7ec375e4b1c7dadf227`, `33a02bd9fd3975c150c592b1c1591c18cf3cc199`.

| Commit | Date (+0700) | Slice | Files | What it does |
|---|---|---|---|---|
| `7d40ae3` | 2026-12-07 18:27 | S2 | 3, +414/−55 | `web: keep scroll-follow through input-less layout shifts at the tail`. Rule F1: the content ResizeObserver's user-scroll-up branch drops following only when input is fresh; otherwise the frame is churn and the view re-glues to the tail. Pins for the input-less frame, the same frame after a wheel and the three collapse-to-fit parks; the restored reader at the exact bottom with e-ink off is pinned. One mirror defect left as an expected failure. |
| `4dd0541` | 2026-12-08 15:23 | header O5, commit 1 | 19, +2165/−49 | `web: add a compact header tier with a Header actions overflow`. At 800 px and below: Navigation, TabBar, a donut-only usage trigger, Notifications and a "Header actions" overflow. `StatusPopover` gains controlled props; its outside-click listener moved onto the panel. New `HeaderActions.tsx`, the `main-head-budget.spec.ts` collision probe and the 1280 baseline. |
| `c954b33` | 2026-12-08 17:45 | P2 | 4, +244/−14 | `web: stop a closed Header actions menu from stealing Escape focus`. The dismiss callback returns while the menu is closed; a unit test pins the no-op. Compact-tier e2e for Server administration and Project processes. Two overclaims in the CSS architecture note corrected. |
| `e880cb3` | 2026-12-08 21:41 | P4 / S2b | 3, +848/−14 | `web: keep scroll-follow parked through system clamps and layout-shift scrolls`. Rule A and Rule B (below). The former expected failure now passes. |
| `33a02bd` | 2026-12-08 22:56 | P4 follow-up | 2, +168/−47 | `web: reset scroll-follow layout stamps on session switch and pin the one-shot absorb`. Both content stamps clear on a session switch; pin P4-A5 now discriminates the one-shot consume; new pin P4-A10. |

What a user sees, per slice:

- **S2 (T3), rule F1.** A layout change above the reader — a collapse, a stream frame — that moves the viewport up inside the tail band no longer mounts the "↓ Latest" pill by itself; the view stays glued to the tail. A real scroll-up with fresh input still parks the reader and shows the pill.
- **Header O5, commit 1 (T1).** At 800 px and below the header reads Navigation · TabBar · donut-only Usage · Notifications · "Header actions". Code, Terminal, Servers, Settings, Server administration and Project processes sit in that overflow, where the MCP and managed-process warnings also surface. The tier is one `matchMedia` signal published as `data-head-tier`; no media or container query is involved. Fixed controls are 36 by 44 px, gaps 4 px. At 801 px and above the DOM order, handlers and geometry are unchanged.
- **P2.** An Escape elsewhere in the page no longer moves focus to the Header actions trigger while its menu is closed.
- **P4 / S2b (T3).** **Rule A:** an input-less scroll-up inside the tail band with layout-shrink evidence is churn, and the view re-glues. **Rule B:** a system clamp that lands at the bottom over an input-backed park keeps the park, so the pill remains the resume control.
- **P4 follow-up.** One ChatView instance is reused across sessions, so the leaving session's content-change stamps could vouch for one scroll in the entering session; they now clear with the other reader transients on a session switch.

Not landed in this lane: header Commit 2 (test-only, gated on the real-device pass), T5 (S3 and S4), and the structural fix for the Go e2e harness (section 8).

Push state: the local `origin/main` ref is `adb06e4`; 8 commits sit above it, 5 of this lane and 3 of other sessions (`0fd564e`, `99165d3`, `0ad6a10`). The coordinator's last count was 17; it was taken while `origin/main` was still `5997f57` and was never re-derived against `origin` (the P4 session checkpoint says so). Push is the operator's call (`make push-checked`). No tag, no PR.

## 3. Decisions

Operator decisions (carried from the session checkpoints):

- **Header design by a debate rubric, at the operator's order.** Verdict **O5 Monitor-first, 71.8 of 100** (B 68.8, A 65.8, D 58.0, C 45.2), confidence medium.
- **T2, a collapsed Activity keeps per-row action rows: leave.** Documented hierarchy: one disclosure state per turn governs activity content, while ARG-9 retains per-message action ownership.
- **T4, the 20 px rail offset: leave.** Documented hierarchy: the grouping doc accepts inline Step and Thinking labels 20 px left of rail labels.
- **T5, synthetic user parts: a separate presentation-policy brief** (S3, S4), not started. Upstream's TUI and session UI filter synthetic user text at the UI layer while the API retains it; neither client's choice is automatically vh-solara policy.
- **"Continue?" rubric** (the operator asked whether to continue): a bounded corrective lane. P2 and P4 were done; Commit 2 of header-o5 stays gated on the real-device pass; zoom-1.25 Chromium remediation dropped; T5 separate.
- **S1 stays "measured and escalated" by design**: its fix is the header O5 slice.

Debate verdicts carried from the Step UI lane that this lane did not reopen: inline chips stay borderless; the 20 px offset stays; the `.tool-spin` rule is kept.

## 4. Perceptual outcome

No operator observation of the result is on record for this lane. The real-device pass (phone at about 390 px, headed desktop at 1280) has not been reported, and no BEFORE/AFTER judgement by the operator was carried into this record. The outcome is recorded as **not yet judged**. Frames exist as uncommitted scratch under `tmp/agent-runs/coord-step-hierarchy/{s1,s2,header-o5,p4}/frames`; they were not re-viewed for this record.

## 5. Validation (full vs targeted)

Every row is **carried**: run by the build agents on the slice bytes named, before the slice was committed. Nothing was re-run for this record.

| Scope | Bytes the run is bound to | Full | Targeted |
|---|---|---|---|
| Header commit (`4dd0541`) | the header slice bytes | typecheck full, clean; web unit full: 292 files, 4085 passed, 1 expected fail at the time (the P4 mirror defect), 1 skipped; full web e2e: 464 passed, 30 skipped, 0 failed — 25 of the skips are `stephier` cells that need `VH_FIXTURE_STEP_HIERARCHY=1` | the collision probe: zero collisions in supported cells except three Chromium zoom-1.25 cells; 1280 unchanged |
| P2 (`c954b33`) | the P2 slice bytes | typecheck clean; web unit: 292 files, 4086 passed, 1 expected fail, 1 skipped (session checkpoint) | Playwright 95 passed (session checkpoint) |
| P4 (`e880cb3`) | the P4 slice bytes | full web e2e, run 3: 495 passed, 5 skipped, 0 failed — run 1 hit the runner's env bug; run 2 had one unrelated flake at `web/tests/e2e/fork-guard.spec.ts:130`; web unit 4103 passed (session checkpoint) | 51 and 12 passed |
| P4 follow-up (`33a02bd`) | the follow-up slice bytes | web unit full: 293 files, 4110 passed, 1 skipped | `scroll-follow.spec.ts` on chromium: 39 passed, 1 skipped; on firefox-eink-scroll: 12 passed |
| Go e2e, diagnosis only | the host working tree at the diagnosis | `go test ./tests/e2e/` PASS twice, in 183.8 s and 184.5 s | — |

- **B1 — full verification: partial, and carried.** Full runs exist for the typecheck, the web unit lane and the full web e2e lane, on the slice bytes the build reports cite. This record does not bind any run to a commit SHA: that binding rests on the gate's tree hash and the committer reports (carried). Lanes 1–4 and 7–10 were not run for the lane. The two Go e2e runs belong to the diagnosis and are not bound to a lane commit. Every browser run was headless; nothing was observed about GPU heat.
- **B2 — clean transition state.** Each commit landed through the gate with an approving review (carried). After `4dd05416` the gate's post-commit index resync did not take effect; the operator cleared it with `git reset --mixed`, and the resync took effect after the next three commits (carried). At writing the working tree holds foreign changes: another session's `host-web/*` files, a parallel build's two modified and one new file under `tests/e2e/`, and one more `web/` file another session is editing again (section 13). This record's own slice is three files under `docs/planning/` plus this file. No global clean-tree claim is made.
- **A — declared-scope coverage.** T1: landed as `4dd0541` and `c954b33`; Commit 2 gated. T2: leave, by decision. T3: landed as `7d40ae3`, `e880cb3`, `33a02bd`. T4: leave, by decision. T5: excluded by decision — a separate brief, not started. S1: measured and escalated, resolved by the header slice.
- **Reviewers.** Whether any commit reviewer re-ran a validation command was not supplied to this record; the approvals are recorded as approving reviews (carried).

## 6. Behavioral closure

Three declarations, one each for the header, S2 and P4. Each is a declaration of crux consistency, not a proof that the cited path ran. The command receipts are carried from the build reports named in section 5.

All three are `result: skipped` with `interaction_evidence: mechanism`, on the coordinator's instruction: every browser run was headless, on a private fixture server, and the operator's real-device pass has not been reported. The receipts are **structural completeness only**. The gate checks that each receipt is present and internally consistent; it does not verify that a user's event reached the handler in the real runtime.

```behavioral-closure
verdict: inconclusive
result: skipped
path: at 800 px and below, a tap on the Header actions trigger opens the overflow, a tap on an item (Code, Terminal, Servers, Settings, Server administration, Project processes) opens that surface, and no two interactive header controls overlap (web/src/components/HeaderActions.tsx, web/src/components/TabBar.tsx, web/src/App.tsx)
verifier: web/tests/e2e/main-head-budget.spec.ts — the collision probe across supported cells, the 1280 baseline, and real taps through the overflow (tapOverflowItem)
command: cd web && npx playwright test tests/e2e/main-head-budget.spec.ts (targeted, and inside the full lane-6 run)
interaction_touching: true
interaction_action: a finger tap on the Header actions trigger, then a finger tap on an overflow item; an Escape keypress closing the surface it opened
interaction_target: the overflow opens as one surface and lists its items; the item's surface opens wholly on screen with every enabled button's centre uncovered; Escape closes exactly that surface without moving the page
interaction_environment: headless Chromium driven by Playwright on the private fixture server (VH_FIXTURE_STEP_HIERARCHY=1), SPA built from the slice bytes — not the operator's device or browser; the two 400 px setup clicks in eink-surfaces.spec.ts are programmatic DOM click()
interaction_verifier: the targeted main-head-budget.spec.ts run; no real-device verifier has run
interaction_outcome: not observed on a real device — the operator's real-device pass has not been reported
interaction_tree: the 4dd0541 slice bytes (landed as 4dd05416688786a9d610dacffbbf91274d293061), extended by c954b33140dd47b501f1d082420c3f979f980c7b
interaction_evidence: mechanism
receipt: carried, not re-run for this record — header commit: full web e2e 464 passed / 30 skipped / 0 failed, zero collisions in supported cells except three Chromium zoom-1.25 cells; P2: compact-tier e2e for Server administration and Project processes at 390 px and 760 px, targeted Playwright 95 passed
```

What the header receipt does not cover: no physical device, display or GPU; the zoom-1.25 Chromium cells still collide; the `eink-surfaces.spec.ts` setup clicks are programmatic (Commit 2 replaces them); nothing shows that a person finds the overflow.

```behavioral-closure
verdict: inconclusive
result: skipped
path: a layout shift inside the tail band with no reader input (a collapse above the reader, a stream frame) no longer mounts the "↓ Latest" pill; a real scroll-up with fresh input still parks the reader and shows the pill (the content ResizeObserver branch, web/src/components/ChatView.tsx)
verifier: web/tests/unit/ChatViewScrollResize.test.tsx (the F1 pins, the e-ink OFF restored-reader pin) and web/tests/e2e/scroll-follow.spec.ts
command: cd web && npx playwright test tests/e2e/scroll-follow.spec.ts (targeted; on the P4 follow-up bytes chromium 39 passed / 1 skipped and firefox-eink-scroll 12 passed)
interaction_touching: true
interaction_action: a finger swipe up inside the chat scroll container while a run above collapses or streams, with no reader input; the same swipe when the reader really scrolled
interaction_target: without input the view stays glued to the tail and no pill mounts; with input the view parks and the "↓ Latest" pill shows
interaction_environment: headless Chromium and headless Firefox (the firefox-eink-scroll project) driven by Playwright on the private flagged fixture — not the operator's device, and not a physical e-ink panel
interaction_verifier: the targeted scroll-follow.spec.ts run; no real-device verifier has run
interaction_outcome: not observed on a real device
interaction_tree: the 7d40ae3 slice bytes (landed as 7d40ae3bfb3e770e57803456934e17605299d8e0); the pins were re-run on the 33a02bd bytes
interaction_evidence: mechanism
receipt: carried, not re-run for this record — S2 build report (unit pins, the e-ink OFF restored-reader pin); P4 follow-up: scroll-follow.spec.ts chromium 39 passed / 1 skipped, firefox-eink-scroll 12 passed
```

```behavioral-closure
verdict: inconclusive
result: skipped
path: Rule A — an input-less scroll-up inside the tail band with layout-shrink evidence is churn and the view re-glues; Rule B — a system clamp that lands at the bottom over an input-backed park keeps the park; a session switch alone never changes the follow state (onScrolled in web/src/components/ChatView.tsx)
verifier: web/tests/unit/ChatViewScrollResize.test.tsx — the "P4 Rule A" and "P4 Rule B" describes, including pins P4-A5, P4-A10, P4-B5 and P4-B8; web/tests/e2e/scroll-follow.spec.ts — the real-page tests 26a, 26b and 26c
command: cd web && npx playwright test tests/e2e/scroll-follow.spec.ts; npm --prefix web run test:unit
interaction_touching: true
interaction_action: a reader scroll-up that parks the reader (a wheel event in the spec, a finger swipe on a device), followed by a collapse-to-fit clamp; the same park followed by a session switch
interaction_target: the park survives the clamp and the pill stays; a session switch alone never drops or re-engages following
interaction_environment: headless Chromium (phone viewport, touch emulation) and headless Firefox driven by Playwright on the private flagged fixture — not the operator's device
interaction_verifier: the targeted scroll-follow.spec.ts run and the full lane-6 run 3 (495 passed / 5 skipped / 0 failed); no real-device verifier has run
interaction_outcome: not observed on a real device
interaction_tree: the e880cb3 slice bytes (landed as e880cb353eb2704ba844f7ec375e4b1c7dadf227), extended by 33a02bd9fd3975c150c592b1c1591c18cf3cc199
interaction_evidence: mechanism
receipt: carried, not re-run for this record — P4 run 3: full web e2e 495 passed / 5 skipped / 0 failed, targeted 51 and 12 passed; P4 follow-up: web unit full 293 files / 4110 passed / 1 skipped
```

Reading of the three: none may be cited as verified. Each routes to the operator's real-device pass (section 11, item 4), which is also the gate on header Commit 2.

This is stricter than the 2026-12-06 record, which counted one headless Playwright hover as outcome evidence and declared that path `proven`. The difference is the coordinator's instruction for this lane, and it is the conservative reading; both records state what they rest on.

No ```decision-record block is declared: this plan ran under the plan system, with no card under `.local/coordinator/tasks/`, so there are no card decision items to carry. The operator decisions are in section 3.

## 7. Known limits

Kept on purpose, judged by the operator for later, or left open with a trigger; none is a defect by itself. Ledger pointers are `P2-WEB-061` and `P2-HARNESS-003`.

- **Chromium at zoom 1.25 on a 390 px phone** (a 312 px visual viewport): three cells still collide. Remediation was dropped by the "Continue?" rubric.
- **`.tabbar-menu-item` sits below the 44 px touch-target floor** — by its rule: 7 px vertical padding, a 13 px font, no `min-height` (`web/src/components/TabBar.module.css:38-42`). Not measured.
- **25 `stephier` cells skip in CI**, because no workflow sets `VH_FIXTURE_STEP_HIERARCHY=1`.
- **The `dismiss` listeners arm on a timer** (`window.setTimeout(…, 0)` in `dismiss`, `web/src/lib/a11y.ts:203-206`); a dismiss in the tick after mount is missed, and the e2e spec waits before pressing Escape.
- **Touch focus may fall to `<body>`** (reported in the lane; not reproduced).
- **Scroll-follow knobs.** The 300 ms churn window (`CONTENT_CHURN_MS`, `ChatView.tsx:114`) is a judgment value. Contract v8's Rule B is broader than what landed: the scrollEl RO bug-2b recovery re-engages on a viewport change. The observer drop path and `onScrolled` arm recovery differently. An idle synthetic net-zero frame without a stream still mounts the pill at a 3 px gap; not seen on the real page.
- **Test seams.** No e2e pin for the closed-menu Escape no-op (jsdom only). No discriminating pin for the session-switch reset of `contentShrinkAt`. A reopen race and a lower-bound gap in the main-head-budget spec. The ChatView unit tests emit a "computations created outside a createRoot or render" warning that the default reporter hides. One unrelated flake at `web/tests/e2e/fork-guard.spec.ts:130`. *Dated note, 2026-12-09 (read at `5bfa5eef`; no test was re-run for it).* **The shrink-reset pin is resolved by `5bfa5eef`:** pin P4-B9 (`web/tests/unit/ChatViewScrollResize.test.tsx:1320`) runs under a frozen clock — a content shrink observed in the leaving session, a session switch, an input-backed park in the entering session, then a within-epsilon arrival with no shrink of its own — and asserts that following re-engages. Receipt, carried from the S4 build's report: mutation — delete only `contentShrinkAt = 0` at `web/src/components/ChatView.tsx:1369`; command — `npm --prefix web run test:unit -- tests/unit/ChatViewScrollResize.test.tsx`; result — 1 failed / 27 passed, `P4-B9` reading `pill: true` where `false` was expected; restore — verified by the sha256 of `ChatView.tsx`, `e81b1759…d3dd`, re-derived for this note and equal to the file at `5bfa5eef`. The file holds 28 cases, which is the 1 and the 27 (read). **The vacuous `coveredButtons` pass is resolved by `23c2fdb9`:** the oracle now takes an explicit expected population, fails on zero examined targets or an unsettled surface, waits for equal rects across two consecutive frame pairs, and records what it examined as a test annotation. Its three negative controls — a wrong selector, zero examined buttons, a covered target — went red on bytes two lines earlier than the landed tree, with textually identical statements (carried from the S3 build's report; the reports are its uncommitted scratch under `tmp/agent-runs/coord-step-hierarchy/s1-s4/pw/`). **The reopen race stays open** (`P2-WEB-061` (9)).
- **Stale wording.** `docs/ai/web-css-architecture.md:166` ("opens" should read "covers"); the "in a Switch" comment at `web/src/tailFollow.ts:11`.
- **Foreign, pre-existing.** The mobile managed panel has no Escape route below 721 px.
- **T5 is not started.** Synthetic user-side text parts still render as prose.

## 8. Go e2e harness diagnosis (no code change in this lane at writing)

Carried from the coordinator; the locators were verified against the `0ad6a10` blob, because a parallel build is editing two of the files.

- **Symptom.** CI run 47852800885 (go job 146745727910, head `adb06e4`): the `tests/e2e` binary died silently while booting the cluster for `TestNotifyFeedConcurrentPullsCoexistWithTunnelTraffic` (`tests/e2e/notify_feed_test.go:436`).
- **Cause.** Ports are reserved by listening and then releasing (`tests/e2e/harness.go:190-197`), so another process can take the port in between; the daemon then hits `log.Fatalf` (`pkg/server/daemon.go:273-274`); and the fatal line goes nowhere because the logger was discarded (`tests/e2e/harness.go:178`, `tests/e2e/multiproject_latency_test.go:122`). The process exits with no output.
- **Frequency.** About 0.5 % per run; 1 silent death in the last 100 CI runs; not a regression.
- **Fix options.** (a) Forward the fatal lines to stderr — diagnostic only; this is the **P5 slice in flight, uncommitted** at writing (`tests/e2e/harness.go` and `tests/e2e/multiproject_latency_test.go` modified, `tests/e2e/harness_test.go` new in the working tree; not reviewed here). (b) Hold the reserved listeners instead of releasing them — the structural fix; it needs a seam in `pkg/server/daemon.go`.
- **Same pattern elsewhere.** `tests/integration/opencode_lifecycle_test.go:155`, `pkg/agent/daemon_version_test.go:343`, `tests/e2e/status_transport_s1_test.go:122-128`.

Ledger: `P2-HARNESS-003` item 4, written as "diagnostic slice in flight, uncommitted", not as done.

## 9. Open follow-ups

Ledger pointers: `P2-WEB-061` (items 1–17) and `P2-HARNESS-003` (items 1–6; item 5 points at `P2-HARNESS-002`). The ledger rows carry the full triggers; the table is the index.

| # | Follow-up | Trigger | Ledger |
|---|---|---|---|
| 1 | Real-device check owed: the compact header at about 390 px on a phone, a headed desktop at 1280, and the scroll rules | Before citing the header, S2 or P4 interaction outcomes as verified | `P2-WEB-061` (1) |
| 2 | Header Commit 2 (test-only): replace the programmatic setup clicks at `web/tests/e2e/eink-surfaces.spec.ts:520-530` | The operator reports the real-device pass, or amends the gate | `P2-WEB-061` (2) |
| 3 | `.tabbar-menu-item` below the 44 px floor | The next change to `TabBar.module.css` | `P2-WEB-061` (3) |
| 4 | 25 `stephier` cells skip in CI (no workflow sets the flag) | A workflow change, or an operator decision to boot the CI fixture with the flag | `P2-WEB-061` (4) |
| 5 | `dismiss` listeners arm on a timer | The next change to `web/src/lib/a11y.ts` | `P2-WEB-061` (5) |
| 6 | Touch focus may fall to `<body>` | Before citing header focus handling on touch as verified | `P2-WEB-061` (6) |
| 7 | Chromium zoom-1.25 cell is a known limitation | An operator decision to support 125 % zoom at 390 px | `P2-WEB-061` (7) |
| 8 | No e2e pin for the closed-menu Escape no-op | The next change to `HeaderActions.tsx` | `P2-WEB-061` (8) |
| 9 | Reopen race in `main-head-budget.spec.ts:800-812` and `:878-883` | The next change to the spec | `P2-WEB-061` (9) |
| 10 | `coveredButtons` (`:404-417`) has no lower bound and measures before the open animation. **Resolved 2026-12-09 by `23c2fdb9`** (note in section 7) | The next change to the spec | `P2-WEB-061` (10) |
| 11 | Doc nit at `docs/ai/web-css-architecture.md:166` | The next change to that doc | `P2-WEB-061` (11) |
| 12 | Mobile managed panel has no Escape route below 721 px (pre-existing) | An operator decision on the managed panel | `P2-WEB-061` (12) |
| 13 | `contentShrinkAt` reset has no discriminating pin. **Resolved 2026-12-09 by `5bfa5eef`** (pin P4-B9; receipt in section 7) | The next change to the scroll-follow block in `ChatView.tsx` | `P2-WEB-061` (13) |
| 14 | Idle synthetic net-zero frame mounts the pill at a 3 px gap | The pill is seen mounted on a real page without input | `P2-WEB-061` (14) |
| 15 | Judgment knobs and contract drift: 300 ms churn window, contract v8 Rule B, observer drop versus `onScrolled`, stale comment at `web/src/tailFollow.ts:11` | The next change to the file each item sits in | `P2-WEB-061` (15) |
| 16 | Test hygiene: the ChatView unit warning; the `fork-guard.spec.ts:130` flake | The unit reporter changes, or the flake recurs | `P2-WEB-061` (16) |
| 17 | T5: separate presentation-policy brief (S3, S4), not started | Operator order | `P2-WEB-061` (17) |
| 18 | Commit-gate post-commit index resync at `.opencode/scripts/commit-gate.sh:1431` failed once | The next commit-gate change, or the next recurrence | `P2-HARNESS-003` (1) |
| 19 | The gate mints a UUID different from the message-file UUID | Same as item 18 | `P2-HARNESS-003` (2) |
| 20 | Stale leftovers in `tmp/commit-gate-message/` and `.git/commit-gate/` | Operator sweep | `P2-HARNESS-003` (3) |
| 21 | Go e2e harness structural fix (section 8); diagnostic slice in flight | The P5 slice lands, or the next silent CI death | `P2-HARNESS-003` (4) |
| 22 | `docs-steward` model configuration | The next `docs-steward` dispatch | `P2-HARNESS-002`; `P2-HARNESS-003` (5) |
| 23 | `features.backlog: false` decision (content not supplied to this record) | Operator | `P2-HARNESS-003` (6) |

## 10. Capture reproducibility

The capture and probe scripts are scratch under `tmp/agent-runs/coord-step-hierarchy/` and are not committed. At writing the slice directories `s1`, `s2`, `header-o5`, `p4` and `p4b` are present, beside `bg-jobs`, `eval`, `exports`, `logs`, `scratch` and `manifest.json`.

Each slice booted a **private fixture server with the flag**, through `bgshell-job`, from a launcher that sets its variables inside the harness-executed command. The P4b launcher (read for this record), `tmp/agent-runs/coord-step-hierarchy/p4b/boot-fixture.sh`: `VH_FIXTURE_ADDR=127.0.0.1:8096`, `VH_FIXTURE_STEP_HIERARCHY=1`, an absolute `VH_DEMO_DIR` under the slice directory (a fresh demo subdir per run), then `web/scripts/fixture-web.sh`, which builds the SPA from the working tree. The other slices keep their own `boot-fixture.sh`.

To reproduce a frame: run the slice's launcher on a free private port, open `?session=stephier` (the seed is served only with the flag), then the slice's probe or Playwright script (`run-pw.sh`, `run-e2e.sh`, the `*-probe.mjs` files). Frame matrices: `p4/frames/{before,after,after2}`, `header-o5/frames`, `s1/frames`, `s2/frames`. Measurements: `s1/measure.json`, `header-o5/measure-*.json`, `p4/out/`, `s2/out/`. A headless frame is not device evidence (section 6).

## 11. What the operator still has to do

1. **Land these records** through the committer — three commits, in order (section 13).
2. **Push** is the operator's call (`make push-checked`): 8 commits sit above the local `origin/main` ref at writing, 5 of them this lane's.
3. **Rebuild and restart the live instance** to see the result.
4. **The real-device pass**: the compact header on a phone at about 390 px (header, Changes tap, Header actions items, back gesture), a headed desktop at 1280 (meant to be unchanged), and both scroll rules. Nothing in section 6 may be cited as verified before it.
5. **Then header Commit 2**, through the committer.
6. **Fix the `docs-steward` model configuration** (`P2-HARNESS-002`).
7. **Decide `features.backlog: false`** (`P2-HARNESS-003` item 6); the decision's content was not supplied to this record.
8. **Sweep the stale gate leftovers**, if wanted — the lock and index area is operator-only territory (`P2-HARNESS-003` item 3).
9. **Scratch.** `tmp/agent-runs/coord-step-hierarchy/` is still present and uncommitted; it is removed by the coordinator's cleanup after the operator has looked.

## 12. Review infrastructure and harness

- The `docs-steward` agent's model configuration is still open; this record was written by the `build` agent in that role (`P2-HARNESS-002`).
- **Stale main index after `4dd05416`** (carried). The gate's post-commit resync, `git read-tree HEAD` at `.opencode/scripts/commit-gate.sh:1431`, did not take effect and its error is swallowed: `git status` showed the 19 slice paths reverse-staged and 10 new files untracked while the worktree equalled HEAD. Nothing was lost and later gated commits were safe (the private index seeds from HEAD); anything reading `git status` saw a dirty tree. The operator cleared it with `git reset --mixed`. The fix belongs in the harness source, because `.opencode/` is generated.
- **Gate UUID mismatch** (carried, not re-derived): the gate mints a lock UUID that differs from the UUID of the message file its canonical flow writes.
- **Leftovers** (present at writing): `.git/commit-gate/` holds three `index-<uuid>` and three `meta-<uuid>` pairs plus diag and probe scratch; `tmp/commit-gate-message/` holds three `msg-<uuid>` files, seven `review-*.json` files and one loose `.tsx`. Which are stale and which a running gate owns was not determined.
- **The tooling was stricter than the hand-off assumed.** `exec-ro` refused `sed`, `node` and every quoted `|` in this session; the normalizer and the one row comparison ran through `exec bash -c`, and line locators were read with the Read tool or bound with `git blame` on the HEAD blob.

## 13. Ledger changes in this record

Three rows were added to `docs/planning/backlog.md` and the normalizer was run in write mode.

- **Working tree at writing.** The last `git status --porcelain` before this record's report; the foreign set changed three times during the session. This record's files: `docs/planning/backlog.md`, `docs/planning/archive/backlog-archive-2026-q4.md`, `docs/planning/archive/index.md` (modified) and this file (new). Foreign, untouched: another session's `host-web/index.html`, `host-web/src/theme.ts`, `host-web/tests/e2e/settings.spec.ts`, `web/src/styles/legacy/40-chat-stream.css`, `docs/ai/chat-activity-grouping.md` and the untracked `web/tests/e2e/thinking-boundary.spec.ts`; the parallel P5 build's `tests/e2e/harness.go`, `tests/e2e/multiproject_latency_test.go` and the untracked `tests/e2e/harness_test.go`.
- **Rows.** `P1-WEB-067` (done, first in `Done`); `P2-WEB-061` (todo, web follow-ups, 17 numbered items with triggers); `P2-HARNESS-003` (todo, commit-gate and Go e2e-harness items, 6 numbered items). The two Later rows say in their Notes that they were filed straight into the ledger on the coordinator's instruction and bypass transport-card intake. The harness items are a new row, not an extension of `P2-HARNESS-002`.
- **IDs.** All three were free across the ledger, the four archive files, `.local/coordinator/` and `docs/` before this record.
- **Normalizer.** Before the edit, `--check` exited 0 (`Done kept in main backlog: 12`, `Later: 25`, `2026-q4: 10 done`, `Pending file updates: none`). After the edit, `--check` reported `Backlog cleanup required` with 13 `done` rows. The write pass moved one row. After it, `--check` exits 0: `Later: 27`, `Done kept in main backlog: 12`, `2026-q4: 11 done`, `Pending file updates: none`.
- **The row that moved.** `P1-DOCS-004` (done 2026-10-30, the oldest `done` row) from `docs/planning/backlog.md` to `docs/planning/archive/backlog-archive-2026-q4.md`, line 11, between `P1-WEB-057` and `P1-WEB-055`. It is **byte-identical**: `diff` of the row in `HEAD:docs/planning/backlog.md` against the row in the archive file prints nothing. The archive index count went from 10 to 11 in both `docs/planning/archive/index.md` and the ledger's Archive Index.
- **A slip caught by the tool.** The first `--check` after the edit rejected `P2-HARNESS-003`: `Expected 7 cells but found 9` — two stray pipes from a quoted shell line. The cell was rephrased before any write.
- **Commit plan** (the `backlog` skill's two-commit normalizer protocol, then the record; nothing is committed at writing):
  1. `docs/planning/backlog.md` **alone** — a backlog-only acquire.
  2. Immediately after, `docs/planning/archive/backlog-archive-2026-q4.md` and `docs/planning/archive/index.md` **together** — the archive-companion commit. Nothing else in either commit.
  3. `docs/checkpoints/2026-12-08-out-of-lane-chat-ui-closeout.md` alone.
  Run `vh-agent-harness exec node .opencode/scripts/normalize-backlog.js --check` before the first commit and again after the second; the committer cannot run `node`, so `build` or the operator runs it.

## Verification

Commands ran in the session that wrote this record (2026-12-08), read-only, against the working tree at `0ad6a10` plus this record.

| Claim | Verifying command/output | Verified |
|-------|--------------------------|----------|
| The five commits are on `main`, in the stated order | `git log --oneline -30` → `33a02bd`, `e880cb3`, `c954b33`, `4dd0541`, `7d40ae3` (interleaved with `0fd564e`, `99165d3`, `adb06e4`); `git rev-parse --abbrev-ref HEAD` → `main` | yes |
| Full SHAs, subjects, dates | `git show -s --format='%H%n%ci%n%s%n%b%n---'` on the five → the SHAs in section 2; 2026-12-07 18:27:48, 2026-12-08 15:23:40, 17:45:26, 21:41:28, 22:56:44 (+0700) | yes |
| File counts per commit | `git show --shortstat --format='%h'` → 3, 19, 4, 3, 2 files; +414/−55, +2165/−49, +244/−14, +848/−14, +168/−47 | yes |
| What each commit does (section 2) | the commit bodies from the same `git show` | yes |
| HEAD at writing | `git rev-parse HEAD` → `0ad6a10f1208c1104a12bb73de489c4f1fad7971` | yes |
| Push state: `origin/main` at `adb06e4`, 8 commits above it, 5 of this lane | `git log --oneline -1 origin/main` → `adb06e4`; `git rev-list --count origin/main..main` → `8`; `git log --oneline origin/main..main` → the eight listed in section 2 | yes (local remote-tracking ref; no fetch) |
| The coordinator's unpushed count of 17 | no command reproduces it; the P4 session checkpoint records "16 … not re-derived against origin", and `origin/main` has moved since | no — superseded by the observed 8 |
| Both plans exist | `ls .opencode/state/sessions/coord-step-hierarchy/plans/` → `2026-12-07T08-10-00-chat-out-of-lane-s1-s2.md`, `2026-12-07T18-14-13-header-o5.md` | yes |
| The brief separates T1–T5 as section 1 says | `Read tmp/agent-runs/coord-step-hierarchy/brief.md` → sections "T1 — phone top bar" … "T5 — synthetic USER prose"; "Shared boundaries" | yes |
| Header rubric: O5 Monitor-first 71.8 (B 68.8, A 65.8, D 58.0, C 45.2), confidence medium | session checkpoint `2026-12-07T11-28-57-s2-committed-header-o5-chosen.md:22` | yes, that the record says so |
| T2 and T4 leave; T5 separate; S1 escalated; Commit 2 gated | session checkpoints `2026-12-08T08-29-43-…`, `2026-12-08T10-48-03-…`, `2026-12-08T14-42-41-…`; the brief's "T2/T4 — leave" | yes, that the records say so |
| "Contract v8" names the task contract's version | the P4 session checkpoint's frontmatter `task_contract_version: 8` and its line "Contract v8 Rule B is broader than landed" | yes |
| Pins P4-A5, P4-A10, P4-B5, P4-B8 exist | `Grep` → `web/tests/unit/ChatViewScrollResize.test.tsx:884`, `:1057`, `:1216`, `:1299` | yes |
| Real-page Rule A and Rule B tests exist | `Grep` → `web/tests/e2e/scroll-follow.spec.ts:2042` (26a), `:2109` (26b), `:2150` (26c), describes at `:2121`, `:2158` | yes |
| The 300 ms churn window and the `contentShrinkAt` reset | `Grep` → `CONTENT_CHURN_MS = 300` at `web/src/components/ChatView.tsx:114`; `contentShrinkAt = 0` at `:1369` | yes |
| The stale "in a Switch" comment | `Read web/src/tailFollow.ts:10-12` → "at a time (draft XOR session, in a Switch)" | yes |
| The `dismiss` timer | `Read web/src/lib/a11y.ts:182-212` → `window.setTimeout(…, 0)` at `:203-206` | yes |
| `.tabbar-menu-item` rule | `Read web/src/components/TabBar.module.css:38-42` → padding 7 px 9 px, font-size 13 px, no `min-height` | yes (the rule; the rendered height was not measured) |
| The `stephier` skip and the missing CI flag | `Grep` → `web/tests/e2e/main-head-budget.spec.ts:558` (`test.skip`), `:73`; `VH_FIXTURE_STEP_HIERARCHY` → no match under `.github/` | yes |
| The two programmatic setup clicks | `Read web/tests/e2e/eink-surfaces.spec.ts:520-530` → the comment at `:520-528`, two `locator.evaluate((el) => el.click())` at `:529-530` | yes |
| The reopen race ranges | `Read web/tests/e2e/main-head-budget.spec.ts:795-816`, `:872-889` → Escape at `:800` then re-tap at `:810-812`; Escape at `:878` then `openProcesses` at `:882-883` | yes (the lines; the race itself was not reproduced) |
| `coveredButtons` range and call sites | `Grep`/`Read` → the function at `:404-417`; called at `:783` and `:840`, both `toEqual([])`, straight after `toBeVisible()` | yes — `:404-417`, not the hand-off's `:404-419` |
| The doc nit | `Read docs/ai/web-css-architecture.md:165-167` → "the two dialogs it opens — Header actions and Servers" | yes |
| The fork-guard flake site | `Read web/tests/e2e/fork-guard.spec.ts:130` → the timed-out-fork test | yes (the line; the flake was not reproduced) |
| The gate resync line | `Read .opencode/scripts/commit-gate.sh:1430-1431` → "# Resync shared index to new HEAD", `git read-tree HEAD` with stderr and error discarded | yes |
| The stale-index episode and the UUID mismatch | session checkpoint `2026-12-08T08-29-43-header-o5-committed-stale-index.md` | yes, that the record says so; neither re-derived |
| Gate leftovers are present | `ls -a .git/commit-gate tmp/commit-gate-message` → three `index-*` and three `meta-*`, diag and probe files; three `msg-*`, seven `review-*.json`, one `.tsx` | yes (present; staleness not determined) |
| `features.backlog: false` | `Grep` → `.vh-agent-harness/vh-harness-profile.yml:2-3` | yes (present); the decision's content — no, not supplied |
| Go diagnosis locators | `git blame -L 178,197 HEAD -- tests/e2e/harness.go` → `log.SetOutput(io.Discard)` at 178, two `freeAddr()` at 190-197; `git blame -L 122,122 HEAD -- tests/e2e/multiproject_latency_test.go`; `Read pkg/server/daemon.go:273-274` (`log.Fatalf`); `tests/integration/opencode_lifecycle_test.go:155`; `pkg/agent/daemon_version_test.go:343`; `tests/e2e/status_transport_s1_test.go:122-128`; `tests/e2e/notify_feed_test.go:436` | yes (bound to the `0ad6a10` blob) |
| CI run, job, rates (0.5 %, 1 in 100) | coordinator hand-off; no network access in this session | no — carried |
| The P5 slice is in flight and uncommitted | `git status --porcelain` → ` M tests/e2e/harness.go`, ` M tests/e2e/multiproject_latency_test.go`, `?? tests/e2e/harness_test.go` | yes (that files are dirty; their content was not read) |
| Cited web and doc lines are the same at `33a02bd` and `0ad6a10` | `git diff --stat 33a02bd9 HEAD` → only `web/src/components/Part.module.css` and `web/src/styles/legacy/40-chat-stream.css` | yes |
| Scratch directories exist | `ls tmp/agent-runs/coord-step-hierarchy/{s1,s2,header-o5,p4,p4b}` → scripts, `frames/`, `out/`, `fixture-demo*` | yes |
| The private fixture server recipe | `Read tmp/agent-runs/coord-step-hierarchy/p4b/boot-fixture.sh` → `127.0.0.1:8096`, `VH_FIXTURE_STEP_HIERARCHY=1`, `VH_DEMO_DIR`, `web/scripts/fixture-web.sh` | yes (P4b; the other launchers were not read) |
| The three IDs were free | `Grep` `P1-WEB-06[7-9]`, `P1-WEB-07`, `P2-WEB-06[1-9]`, `P2-HARNESS-00[3-9]` over `docs/planning` and `.local/coordinator` → none; over `docs` → only the regex string in the 2026-12-06 checkpoint | yes |
| Normalizer baseline | `--check` before the edit → exit 0, `Done kept in main backlog: 12`, `Later: 25`, `2026-q4: 10 done`, `Pending file updates: none` | yes |
| The three new rows are 7-cell with unique IDs | `--check` after the edit → `Backlog cleanup required` with the summary (no `Expected 7 cells`, no `Duplicate task ID`) after one rephrase (section 13) | yes |
| Which row moved, and byte identity | write pass, then `--check` → exit 0, `Later: 27`, `Done kept in main backlog: 12`, `2026-q4: 11 done`, `Pending file updates: none`; `diff` of `HEAD:docs/planning/backlog.md`'s `P1-DOCS-004` row against the archive file's → `BYTE-IDENTICAL`; the row is at archive line 11 | yes |
| The normalizer changed only the expected lines | `git diff -U0 -- docs/planning` → `+P1-DOCS-004` in the archive; index `10` → `11`; in the ledger `+P2-WEB-061`, `+P2-HARNESS-003`, `+P1-WEB-067`, `−P1-DOCS-004`, and the Archive Index count `10` → `11`; `git diff --numstat` → `1 0`, `1 1`, `4 2` | yes |
| This record's own files | `git status --porcelain` → ` M docs/planning/backlog.md`, ` M docs/planning/archive/backlog-archive-2026-q4.md`, ` M docs/planning/archive/index.md`, `?? docs/checkpoints/2026-12-08-out-of-lane-chat-ui-closeout.md`; everything else is foreign (section 13) | yes |
| All validation counts (section 5) | build reports carried in the coordinator hand-off and the session checkpoints | no — carried; not re-run |
| Touch focus to `<body>`; the idle net-zero frame at a 3 px gap; the ChatView unit warning; no Escape route below 721 px; the observer-drop asymmetry; the zoom-1.25 cells | coordinator hand-off and session checkpoints | no — carried; not reproduced |

## Findings

- **The unpushed count in the hand-off is stale.**: the coordinator's 17 is a running count last checked when `origin/main` was `5997f57`; the local remote-tracking ref now sits at `adb06e4` and 8 commits are above it, 5 of them this lane's. source=`git log --oneline -1 origin/main`, `git rev-list --count origin/main..main`, and the P4 session checkpoint's "not re-derived against origin", confidence=high, type=fact
- **The dirty-tree premise in the hand-off changed while this record was written.**: the two `web/` files it names (`web/src/components/Part.module.css`, `web/src/styles/legacy/40-chat-stream.css`) were committed by another session as `0ad6a10` before this session started, and `40-chat-stream.css` is dirty again; the parallel build began editing `tests/e2e/harness.go` and `multiproject_latency_test.go` during this session. source=`git log`, `git status --porcelain` at the start and at the end, confidence=high, type=fact
- **One hand-off locator is two lines wide.**: `coveredButtons` spans `web/tests/e2e/main-head-budget.spec.ts:404-417`; the hand-off said `:404-419`. Recorded at the verified range. source=`Read` on the spec, confidence=high, type=fact
- **"Contract v8" is the task contract's eighth version**, not a code contract file: the P4 session checkpoint carries `task_contract_version: 8` and the sentence about Rule B. The contract itself lives in session memory, not in the repo. source=session checkpoint frontmatter, confidence=high, type=fact
- **`.opencode/scripts/commit-gate.sh` is a generated file**, so the three commit-gate items cannot be fixed by editing it; the fix belongs in `.vh-agent-harness/` or upstream. source=AGENTS.md "Extending the harness" and the stale-index session checkpoint ("fix belongs upstream"), confidence=high, type=inference
- **The harness row's Area code is a compromise.**: `P2-HARNESS-003` is filed under `HARNESS` (`.opencode/`, `.vh-agent-harness/`) on the coordinator's grouping, but its Go e2e item sits in `tests/` and `pkg/server/`. The row says so. source=the ledger's Area Legend and the coordinator's instruction, confidence=high, type=fact
- **This record classes headless evidence more strictly than the 2026-12-06 record.**: there, a headless Playwright hover was `interaction_evidence: outcome` and its path `proven`; here, three headless paths are `mechanism` and `skipped` on the coordinator's instruction. AGENTS.md requires "the real runtime/browser/device — NOT a mocked, jsdom, or headless stand-in", which admits both readings. source=both records and the hand-off, confidence=medium, type=inference
- **An existing row carries a stale pointer.**: `P2-WEB-060`'s Notes end with "Capture recipe for the mock frames: section 8 of the checkpoint"; in `docs/checkpoints/2026-12-06-chat-step-hierarchy-o1-closeout.md`, section 8 is "Open follow-ups" and section 11 is "Capture reproducibility". Not fixed here (not this record's row). source=`cut -c1850-7000` on the ledger and the 2026-12-06 checkpoint's headings, confidence=high, type=fact
- **The new rows repeat what the hand-off says about validation.**: the web unit count moved 4085 → 4086 → 4103 → 4110 across the slices on different bytes, with other sessions landing in between; not reconciled here. source=the hand-off and the session checkpoints, confidence=medium, type=inference

## Contradictions

- **Hand-off vs tree, unpushed count** — 17 supplied, 8 observed (Findings, first item). Both are recorded: the row and section 2 give the observed figure and say where 17 came from.
- **Hand-off vs tree, dirty files** — the two `web/` files named as dirty are committed (`0ad6a10`), one of them is dirty again, and the parallel build's `tests/e2e/*` edits appeared during this session (Findings, second item). None of them was touched.
- **Hand-off vs tree, one locator** — `coveredButtons` is `:404-417`, not `:404-419`. Recorded at the verified range.
- **Hand-off vs supplied content** — "The `features.backlog: false` decision" was supplied without its content. The setting is verified present; the row says the decision's content was not supplied and not re-derived.
- **Process tension, flagged for the coordinator** — the `backlog` skill's drain-first rule files follow-ups as transport cards under `.local/coordinator/tasks/` first and promotes them only on a boundary and with a Definition of Ready. `P2-WEB-061` and `P2-HARNESS-003` were written straight into the ledger on the coordinator's instruction, as `P2-WEB-060` and `P2-WEB-059` were before them. The boundary relied on is must-survive-session. The Definition of Ready is only partly met: each item has a trigger and a file scope, but no validation plan. Both rows say so; no transport card was written; the coordinator can still file one.
- **Evidence class, this record vs the 2026-12-06 record** — a headless Playwright hover was outcome evidence there and mechanism evidence here (Findings). The coordinator's instruction is followed; the difference is stated in section 6 rather than smoothed over.
- **Ledger Area vs the hand-off's grouping** — the Go e2e harness item is under "Harness" in the hand-off but sits in `tests/` and `pkg/server/`; it is filed in the `HARNESS` row with a note (Findings).
- **Pre-existing drift, not fixed here** — the "section 8" pointer in `P2-WEB-060` (Findings), and `docs/planning/current-index.md`'s "Latest Checkpoint" pointer, which still names a 2026-08-20 file.
- **No contradiction detected** between the five commit subjects and file counts, the coordinator's table, and the session checkpoints' commit records; or between the brief's T1–T5 reading and the coordinator's decisions.

---

## P5 landing update (2026-12-08)

Dated addendum to the record above, written after the Go e2e harness diagnostic slice (P5) landed. It supersedes the passages listed under "Superseded passages": the status text that describes the slice as in flight or uncommitted, the follow-up that points at it, and the pending commit plan. Those passages stay as written, because they are the dated observations of the session that wrote this record. Nothing here upgrades them, and no run from that session is re-labelled as verification of the changed bytes.

**Evidence tiers in this section.** **Verified** rows were re-derived in the session that wrote this section, read-only, against the working tree at `df9f7cca88315f3856dd13c2dcadf783cca4627f` (`main`), which is HEAD. **Carried** rows rest on the P5 build's report as the coordinator handed it over. No test, build or probe was repeated. The commands that ran were read-only inspection (git log, show, diff, status, rev-parse; reads of the cited files) and the backlog normalizer's `--check`.

**Dates.** The commit's author and committer date is 2026-12-09 01:50:35 +0700, which is 2026-12-08 18:50:35 UTC. This section was written on 2026-12-09 (+0700), minutes after the commit. The heading keeps the date it was ordered with.

### Landing

- **Commit.** `df9f7cca88315f3856dd13c2dcadf783cca4627f`, parent `5eb112261379b978226f779c3f147a66ffd106b6`, subject `tests(e2e): forward fatal standard-log lines instead of discarding them`. Verified: it is HEAD. Through the gated commit: carried.
- **Review.** `approve`, four leaves, confidence high, risk low. Carried from the coordinator; no review record was looked up for this section.
- **Order.** A debate rubric at the operator's order set it: P5 first, then the truthful docs. Carried.
- **Files** (verified, `git show --numstat`): `tests/e2e/harness.go` +95/−1, `tests/e2e/harness_test.go` new with 235 lines, `tests/e2e/multiproject_latency_test.go` +1/−2.

### Superseded passages

Line numbers are those of this file with this section appended at its end; every earlier line is where it was.

Status text that says the slice is in flight or uncommitted:

| Line | Passage as written | Status now |
|---|---|---|
| 5 | "a parallel build's edits under `tests/e2e/`" | committed as `df9f7cca` |
| 76 | "a parallel build's two modified and one new file under `tests/e2e/`" | committed as `df9f7cca` |
| 162 | "because a parallel build is editing two of the files" | no build is editing them; the three files equal HEAD |
| 167 | "this is the **P5 slice in flight, uncommitted** at writing" | landed as `df9f7cca`; reviewed with `approve` (carried) |
| 170 | the ledger row, "written as 'diagnostic slice in flight, uncommitted'" | the row reads "diagnostic slice landed as `df9f7cca`"; still not done |
| 198 | follow-up 21, "diagnostic slice in flight", trigger "The P5 slice lands, or the next silent CI death" | the diagnostic slice has landed; the structural fix and the `Daemon.Start()` error slice remain open |
| 234 | "the parallel P5 build's `tests/e2e/harness.go`, … and the untracked `tests/e2e/harness_test.go`" | committed as `df9f7cca` |
| 282 | the Verification row "The P5 slice is in flight and uncommitted" | superseded by this section's verification table |
| 298 | Findings, second item: "the parallel build began editing `tests/e2e/harness.go` and `multiproject_latency_test.go` during this session" | a true observation of that session; the edits have landed |
| 310 | Contradictions, second item: "the parallel build's `tests/e2e/*` edits appeared during this session" | the same |

The follow-up wording is line 198. The pending commit plan is line 212 ("three commits, in order (section 13)") and lines 240–244 (the commit plan of section 13, "nothing is committed at writing"); both are superseded by the replacement sequence below.

Left as written, because still true:

- Line 42: the structural fix for the Go e2e harness has not landed.
- Line 160: section 8's heading — no code change in this lane; `df9f7cca` is a separate build's commit.
- Lines 73 and 75, and lines 164–166 and 168: the diagnosis, its two runs and its locators at `0ad6a10`.
- Lines 61 and 220: "uncommitted scratch" under `tmp/agent-runs/` is scratch, not the slice.
- Lines 44 and 213 say 8 commits sit above the local `origin/main` ref, at writing. At this update the count is 12 and the ref is still `adb06e4` (`git rev-list --count origin/main..main`; local remote-tracking ref, no fetch).

### Replacement commit sequence

P5 first, then the ledger alone, then the archive files, then this record. The `backlog` skill's rule holds for the rest: the ledger travels in a backlog-only commit, the archive companions in a commit of their own, and nothing else rides in either.

1. `tests/e2e/harness.go`, `tests/e2e/harness_test.go`, `tests/e2e/multiproject_latency_test.go`: **landed** as `df9f7cca`.
2. `docs/planning/backlog.md` alone: pending.
3. `docs/planning/archive/backlog-archive-2026-q4.md` and `docs/planning/archive/index.md` together: pending.
4. `docs/checkpoints/2026-12-08-out-of-lane-chat-ui-closeout.md` alone: pending.

Run `vh-agent-harness exec node .opencode/scripts/normalize-backlog.js --check` before the second commit and again after the third; the committer cannot run `node`. At this update the check exits 0 (the table below).

### What the slice does

- **Both discard sites are replaced.** The two former `log.SetOutput(io.Discard)` sites call `filterStdLog()` (`tests/e2e/harness.go:179`, `tests/e2e/multiproject_latency_test.go:121`), which installs `testLogWriter` on the standard logger (`tests/e2e/harness.go:451`). No `log.SetOutput(io.Discard)` is left under `tests/e2e/`. Verified.
- **Forwarding rule** (verified, `tests/e2e/harness.go:362-374` and `:436-451`). A record is forwarded as `[stdlog] <record>` when it contains any of `Fatal`, `fatal`, `FATAL`, `panic`, `Dial failed`, `address already in use`, `listen tcp`. Matching is a case-sensitive `strings.Contains` over the whole record. Every other record writes zero bytes.
- **Bare `failed` is dropped on purpose** (option C of the debate). Under a broad rule a healthy `go test -v` run forwarded about 175 benign retry lines; under the final rule it forwards 15, all `Dial failed`. Carried.

### What the slice does not do

- **The port race stays.** Reservation is still listen-then-release (`tests/e2e/harness.go:191-198`), and `log.Fatalf` is still at `pkg/server/daemon.go:273-274`. The slice makes the next silent death diagnosable; it does not prevent it. The natural 0.5 % race is not reproducible on demand (carried).
- **The discarded `Daemon.Start()` errors stay.** Three sites still drop the returned error inside their own goroutine and then wait 10 s for readiness: `tests/e2e/harness.go:264`, `tests/e2e/multiproject_latency_test.go:160` and `tests/e2e/status_transport_s1_test.go:132`, with the `waitHTTP` calls at `:266`, `:162` and `:133`. No `Daemon.Start()` control flow changed. Verified.
- **Nothing under `pkg/` changed.** The integration tests still discard the logger (`tests/integration/opencode_lifecycle_test.go:49`, `tests/integration/notify_lifecycle_test.go:107` and `:484`) and reserve ports the same way (`tests/integration/opencode_lifecycle_test.go:155`). In `pkg/agent`, `captureLog` (`daemon_version_test.go:75-81`) swaps the standard logger for a buffer that its two callers read in assertions, so what the logger writes there does not reach the test output unless an assertion fails (`:198-213`, `:303-324`). Verified by reading.

### Evidence and its binding

All carried: build-reported, on the final bytes, and none of it re-run for this section.

- gofmt clean; `go build ./...` and `go vet ./tests/e2e/` pass.
- The table test has 24 cases plus a newline test and a consumed-byte assertion. The shape is verified by reading `tests/e2e/harness_test.go`: `TestTestLogWriter` holds 24 cases, 8 forwarded and 16 dropped, each asserting the consumed byte count; `TestTestLogWriterTerminatesForwardedLine` is the newline test.
- Two red-capable flips went red on the expected subtests.
- A forced registration-port conflict through `go test -overlay` printed `[stdlog] … Daemon registration server failed: listen tcp …: bind: address already in use` before `FAIL`, where the old sink printed a bare `FAIL`.
- Full lane 3 passed: `ok` in 183.9 s with `-v`, 184.3 s without.
- **Binding.** The evidence was taken on the working tree at `75486d1` plus the slice bytes (carried). The commit landed on `5eb1122`. The Go tree is byte-identical at the two commits: `git diff --name-only 75486d1 5eb1122` lists seven files — `Dockerfile`, `Dockerfile.e2e`, `host-web/src/theme.ts`, `web/src/index.tsx`, `web/src/themeCatalog.ts`, `web/src/themeColorMeta.ts` and `web/tests/unit/hostWebCrossTreeImport.guard.test.ts` — and no `.go` file, `go.mod` or `go.sum` (verified). The Go tree is clean at `df9f7cca` (`git status --porcelain -- tests pkg cmd` prints nothing; verified), so the committed Go bytes are the parent's Go bytes plus the three slice files.
- **Not evidence of the changed bytes.** The two `go test ./tests/e2e/` runs in section 5 (183.8 s and 184.5 s) belong to the diagnosis and ran on the harness before the change. They do not verify `df9f7cca`, and nothing here says they do.

### Review limits

Carried: the commit review's findings, none of them blocking. They are limits of `df9f7cca`.

- No retained automated test exercises the real bind-failure path end to end; only the overlay probe did.
- `TestFilterStdLogInstallsWriter` cannot fail in the real run order, because `TestMain` already installs the writer: it boots the shared cluster before `m.Run()` (`tests/e2e/coordination_test.go:20-30`). Verified by reading.
- The `testLogWriter` comment overstates the consumed-byte return. It says every call reports the whole record as consumed (`tests/e2e/harness.go:416-418`); `Write` returns `0, err` when the write to stderr fails (`:430-432`). Verified by reading.
- Lowercase `fatal` also matches a `non-fatal` line, `pkg/web/session_index.go:39`. The line is verified; that lane 3 never reaches it is carried.
- Bare `failed` sites that print only in unhealthy runs (notify persist, aggregator hydration, proxy) are now dropped.

### What is still open

`P2-HARNESS-003` stays `todo` under `Later`. The landing does not complete it. Item 4 now reads: diagnostic slice landed as `df9f7cca`, targeted standard-log forwarding only; the listen/release port race and the discarded `Daemon.Start()` errors remain unresolved.

- **Still owed:** the structural fix — hold the reserved listeners instead of releasing them, which needs a seam in `pkg/server/daemon.go`.
- **Also owed:** surface the returned `Daemon.Start()` errors at the three sites named above, after inspecting the Start/readiness lifecycle, the integration startup and reservation paths, and the logger buffer. Validation: force a user-port conflict through the real startup path and observe an explicit returned cause before the existing 10-second readiness timeout; a successful startup and readiness stay unchanged.
- **Trigger.** The row's trigger now reads `path_touched(tests/e2e/harness.go)`, armed since the P5 slice landed as `df9f7cca`, or the next silent CI death. The two forms of the trigger differ: the ledger row said `path_touched(tests/e2e/harness.go)` once the P5 slice lands, and the table in section 9 says "The P5 slice lands, or the next silent CI death". The row was corrected on its own literal form, so the landing released the hold on the `path_touched` arm and the arm is treated as armed. On the table's shorter form the trigger has fired. The row stays in `Later` either way.

### Ledger change in this update

One row, `P2-HARNESS-003`, item 4 of its Notes cell (`docs/planning/backlog.md:91`). Its status, its section and its other five items are unchanged. Five passages changed:

1. The head. "diagnostic slice in flight, uncommitted:" became "diagnostic slice landed as `df9f7cca`: targeted standard-log forwarding only. The listen/release port race and the discarded `Daemon.Start()` errors remain unresolved." The CI run that the old colon introduced is now introduced by "Symptom:".
2. The sentence "The in-flight P5 slice forwards the fatal lines to stderr (diagnostic only; not landed at writing)." became the landing description: the three files, the forwarding rule with the final token list, the option C counts, and the scope and review limits.
3. After the structural-fix sentence: "Also owed. Surface returned `Daemon.Start()` errors while awaiting readiness at … successful startup and readiness stay unchanged."
4. The line-number note. "bound to the HEAD blob; a parallel build is editing two of the files" became "bound to that commit's blob, while the P5 build was still editing two of the files; at `df9f7cca` the `tests/e2e/harness.go` lines it cites moved down by one and `tests/e2e/multiproject_latency_test.go:122` up by one", followed by "except the pointers added with the landing, which are at `df9f7cca`".
5. The trigger. "once the P5 slice lands" became ", armed since the P5 slice landed as `df9f7cca`".

Two sentences in the row are left as written on purpose. The "Cause:" sentence keeps its discard locators (`tests/e2e/harness.go:178`, `tests/e2e/multiproject_latency_test.go:122`): they are true at `0ad6a10`, and the line-number note covers the shift. "Validation plan per item is NOT stated at intake" still describes the intake, although item 4 now carries a validation plan for the `Daemon.Start()` error slice.

### Verification (this section)

Commands ran in the session that wrote this section, read-only, against the working tree at `df9f7cca` plus the ledger edit and this section.

| Claim | Verifying command/output | Verified |
|-------|--------------------------|----------|
| The commit, its parent, its subject | `git rev-parse HEAD` → `df9f7cca88315f3856dd13c2dcadf783cca4627f`; `git show --stat --format=%H%n%P%n%ci%n%s%n%b df9f7cca` → that SHA, parent `5eb112261379b978226f779c3f147a66ffd106b6`, the subject above | yes |
| Author and committer date | the `%ci` field of the `git show` above (committer date) and `git log -1 --format=%ai df9f7cca` (author date) → `2026-12-09 01:50:35 +0700`, both | yes |
| Files and line counts | `git show --numstat --format=%h df9f7cca` → `95 1 tests/e2e/harness.go`, `235 0 tests/e2e/harness_test.go`, `1 2 tests/e2e/multiproject_latency_test.go` | yes |
| No discard site is left under `tests/e2e/`; both former sites call `filterStdLog()` | Grep for `log.SetOutput`, `filterStdLog` and `io.Discard` over `tests/e2e/*.go` → `filterStdLog()` at `harness.go:179` and `multiproject_latency_test.go:121`; `io.Discard` only in two response-body drains (`queue_recovery_test.go:104`, `notify_feed_test.go:483`) and in comments | yes |
| The forwarding rule | `Read tests/e2e/harness.go:362-374` and `:436-451` → the seven markers, `strings.Contains` per marker, the `[stdlog] ` prefix, `len(p), nil` for a dropped record | yes |
| 24 cases, a newline test, a consumed-byte assertion | `Read tests/e2e/harness_test.go` → `TestTestLogWriter` with 8 forwarded and 16 dropped cases, each checking the consumed byte count; `TestTestLogWriterTerminatesForwardedLine` | yes (read; not run) |
| `TestMain` installs the writer first | `Read tests/e2e/coordination_test.go:20-30` → `StartCluster()` before `m.Run()`; `StartCluster()` at `harness.go:167` returns `StartClusterWithOptions()`, which calls `filterStdLog()` at `:179` | yes (read; not run) |
| The comment overstates the consumed-byte return | `Read tests/e2e/harness.go:416-418` against `:430-432` | yes (read) |
| The three discarded `Daemon.Start()` errors and the 10 s readiness waits | `Read` → `_ = d.Start()` at `harness.go:264`, `multiproject_latency_test.go:160`, `status_transport_s1_test.go:132`; `waitHTTP` with `10*time.Second` at `:266`, `:162`, `:133` | yes |
| The integration and reservation pointers | Grep `log.SetOutput` under `tests/integration` → three hits: `opencode_lifecycle_test.go:49`, `notify_lifecycle_test.go:107`, `:484`; `Read opencode_lifecycle_test.go:155` → `freeAddr` | yes |
| The logger buffer | `Read pkg/agent/daemon_version_test.go:66-81`, `:198-213`, `:303-324` → `captureLog` and its two callers | yes (read) |
| The `non-fatal` line | `Read pkg/web/session_index.go:39` → the `[opencode-index] session-list index converge failed (non-fatal, …)` record | yes (the line); that lane 3 never reaches it — no, carried |
| `log.Fatalf` and the reservation are unchanged | `Read pkg/server/daemon.go:266-277`; `Read tests/e2e/harness.go:188-198` | yes |
| The Go tree is byte-identical at `75486d1` and `5eb1122` | `git diff --name-only 75486d1 5eb1122` → the seven files listed under "Evidence and its binding" | yes |
| The Go tree is clean at `df9f7cca` | `git status --porcelain -- tests pkg cmd` → no output | yes |
| gofmt, build, vet, the two flips, the overlay probe, 183.9 s and 184.3 s, the 175 and 15 counts, the 0.5 % race | the P5 build's report as handed over | no — carried; not re-run |
| Review `approve` with four leaves, confidence high, risk low; the debate order | coordinator hand-off | no — carried |
| The ledger row after the edit | `normalize-backlog.js --check` → exit 0, `Later: 27`, `Done kept in main backlog: 12`, `2026-q4: 11 done`, `Pending file updates: none`; `Read docs/planning/backlog.md:91` → `todo` under `Later`, seven cells | yes |
| The tree at this update | `git status --porcelain` at the start and at the end of this update → this record's four paths, unchanged (` M` on the ledger and the two archive files, `??` on this file); the foreign set grew from four to six while the section was written: ` M host-web/index.html`, ` M web/index.html`, ` M web/playwright.config.ts`, ` M web/tests/e2e/thinking-boundary.spec.ts`, ` M web/tests/unit/themeColorMeta.test.ts`, `?? web/tests/unit/themeColorFallbackParity.test.ts`; none of them touched | yes |
| The unpushed count | `git log --oneline -1 origin/main` → `adb06e4`; `git rev-list --count origin/main..main` → `12` | yes (local remote-tracking ref; no fetch) |
| The line numbers cited under "Superseded passages" | `Read` of this file before the section was appended → the passages sit at the lines named, and the file ended at line 317 | yes |

### Findings and contradictions (this section)

- **The heading's date is the commit's UTC date, not its local date.**: author and committer date 2026-12-09 01:50:35 +0700, which is 2026-12-08 18:50:35 UTC; the host clock read `2026-12-09T01:57:43+07:00` at the reading taken during this update. source=the `%ci` and `%ai` fields of `git show` and `git log -1` on `df9f7cca`, `date -Iseconds`, confidence=high, type=fact
- **The row's trigger was written in two forms.**: the ledger said `path_touched(tests/e2e/harness.go)` once the P5 slice lands; section 9's table said "The P5 slice lands". Corrected on the ledger's literal form. source=`Read docs/planning/backlog.md:91`, line 198 of this file, confidence=medium, type=inference
- **The commit plan grew by one step.**: three commits were pending at writing; the P5 commit landed first, so the sequence is four steps with the first done. source=lines 212 and 240–244 against `git log --oneline -12`, confidence=high, type=fact
- **One sentence of the ledger row is now narrower than the row.**: "Validation plan per item is NOT stated at intake" still holds for the intake, and item 4 has stated a validation plan since this update. Left as written and named here. source=`Read docs/planning/backlog.md:91`, confidence=high, type=fact
- **Contradictions between the hand-off and the tree: none detected.** The commit, parent, files and line counts the coordinator supplied match `git show`.

---

## S5 landing update (2026-12-10)

Dated addendum to the record above, written after the Go e2e harness slice S5 landed. It supersedes the passages listed under "Superseded passages": the status text that says the discarded `Daemon.Start()` errors stay unresolved, and the follow-up that points at that slice. Those passages stay as written, because they are the dated observations of the sessions that wrote them. Nothing here upgrades them, and no run from those sessions is re-labelled as verification of the changed bytes.

**Evidence tiers in this section.** **Verified** rows were re-derived in the session that wrote this section, read-only, against the working tree at `decfba79938679e5ee0b992df26ad7c5236a1928` (`main`), which is HEAD. **Carried** rows rest on the S5 build's report as the coordinator handed it over. No test, build or probe was repeated. The commands that ran were read-only inspection (git log, show, rev-parse, status, merge-base; reads of the cited files) and the backlog normalizer's `--check`. The session was the `build` agent, dispatched by the read-only coordinator; it made no commit and no git mutation.

**Dates.** The commit's author and committer date is 2026-12-10 14:23:59 +0700, which is 2026-12-10 07:23:59 UTC. This section was written on 2026-12-10 (+0700), minutes after the commit; the host clock read `2026-12-10T14:28:38+07:00` at the reading taken during this update. The section is dated by the commit's day, 2026-12-10. The heading was first written with the date the section was ordered with, 2026-12-09, and was corrected to the commit's date on 2026-12-10, on the coordinator's instruction.

### Landing

- **Commit.** `decfba79938679e5ee0b992df26ad7c5236a1928`, parent `872200091fcf89be8e5ba0bce07752d8e5985cce`, subject `tests: surface the e2e controller user-port startup error`. Verified: it is HEAD, and `df9f7cca` is its ancestor. Whether it went through the gated commit was not supplied to this section and was not re-derived.
- **Review.** `approve`, four leaves, 0 block, 6 defer, 7 drop. Static only: no reviewer could re-run a Go command. Carried from the coordinator; the defers and the drops were not itemized in the hand-off.
- **Files** (verified, `git show --numstat`): `tests/e2e/harness.go` +105/−6, `tests/e2e/harness_test.go` +233/−0, `tests/e2e/multiproject_latency_test.go` +1/−2, `tests/e2e/status_transport_s1_test.go` +1/−2. Four files, +340/−10, all under `tests/e2e/`.

### Superseded passages

Line numbers are those of this file with this section appended at its end; every earlier line is where it was. The lines were found by a search for `Start()`; line 198 carries no such text and is reached through line 349, the P5 update's own row for it.

Passages that say the discarded `Daemon.Start()` errors stay unresolved:

| Line | Passage as written | Status now |
|---|---|---|
| 198 | follow-up 21, "Go e2e harness structural fix (section 8); diagnostic slice in flight" | both diagnostic slices have landed, `df9f7cca` and `decfba79`; the structural fix and the remainders below are open |
| 349 | the P5 table's row for line 198: "the structural fix and the `Daemon.Start()` error slice remain open" | the `Daemon.Start()` error slice has landed as `decfba79`; the structural fix remains open |
| 385 | "The discarded `Daemon.Start()` errors stay. Three sites still drop the returned error … No `Daemon.Start()` control flow changed." | true of `df9f7cca`. Superseded: at all three sites the error now reaches the caller as the cause, before the readiness timeout |
| 412 | "the listen/release port race and the discarded `Daemon.Start()` errors remain unresolved" | the row's head now reads: two diagnostic slices landed, the port race unresolved, the rest listed under "Still open" |
| 415 | "**Also owed:** surface the returned `Daemon.Start()` errors at the three sites …", with its validation plan | done as `decfba79`. The plan's conflict case is the retained test `TestStartClusterUserPortHeldSurfacesBindError` (carried) |
| 422 | ledger change 1, quoting the head "… and the discarded `Daemon.Start()` errors remain unresolved." | a true description of the P5 update's edit; the head it quotes has since been replaced |
| 424 | ledger change 3, quoting "Also owed. Surface returned `Daemon.Start()` errors while awaiting readiness at …" | the same; the passage it describes is replaced in the row |
| 428 | "item 4 now carries a validation plan for the `Daemon.Start()` error slice" | the same; the row no longer carries that plan as owed. It records the plan's result |
| 444 | the Verification row "The three discarded `Daemon.Start()` errors and the 10 s readiness waits" | true of `df9f7cca`; superseded by this section's verification table |

Left as written, because still true:

- Line 359 (which points at line 42): the structural fix for the Go e2e harness has not landed.
- Line 414: still owed — hold the reserved listeners instead of releasing them, which needs a seam in `pkg/server/daemon.go`.
- Line 384: the port race stays, and `log.Fatalf` is still at `pkg/server/daemon.go:273-274`. Its `tests/e2e/harness.go:191-198` pointer is at `df9f7cca`; at `decfba79` the two `freeAddr()` calls are at `:211` and `:216`.
- Line 386: nothing under `pkg/` changed — true of `df9f7cca`, and `decfba79` changes nothing there either.
- Lines 400–408: the review limits of `df9f7cca`. They are limits of that commit, not of `decfba79`.
- Lines 164–170: the diagnosis and its locators at `0ad6a10`.

### What the slice does

Verified by reading at `decfba79`; nothing was run.

- **One controller step for all three boot sites.** `startController` (`tests/e2e/harness.go:569-577`) is called at `harness.go:286`, `tests/e2e/multiproject_latency_test.go:161` and `tests/e2e/status_transport_s1_test.go:132`. The former `go func() { _ = d.Start() }()` is gone from all three, and no site under `tests/e2e/` discards `Daemon.Start()` any more. The other `.Start()` calls there start worker agents.
- **How the error travels.** `Daemon.Start()` runs on its own goroutine and sends its error to a one-slot buffered channel. The unchanged `waitHTTP` readiness wait runs on a second goroutine. `awaitControllerStart` (`:589-601`) returns a Start error as `user-port server failed to start: …` as soon as one has landed, before the readiness timeout, and returns the readiness result otherwise: nil on the first 200, or the wait's own timeout error. When both settle together the Start error wins, through a non-blocking look at the Start channel after readiness (`:594-598`).
- **The timeout is named and unchanged.** `controllerReadyTimeout = 10 * time.Second` (`:534`) replaces the three literal `10*time.Second`.
- **A test-only seam.** The unexported option `withPinnedUserAddr` (`:175`) sets `clusterOptions.userAddr` (`:105`). The boot then uses that address as is and reserves no user port (`:208-215`). Every exported option leaves it empty, and an ordinary boot still reserves both ports with `freeAddr()`.
- **The callers keep their messages.** `StartClusterWithOptions` returns `controller did not come up: …` (`harness.go:286-288`); `startMPClusterShaped` calls `cancel()` and fails with `mp controller did not come up: …` (`multiproject_latency_test.go:161-164`); `startS1Daemon` fails with `s1 controller did not come up: …` (`status_transport_s1_test.go:132-134`).
- **Three retained tests** in `tests/e2e/harness_test.go`:
  - `TestStartClusterUserPortHeldSurfacesBindError` (`:269`) holds the user port, pins it and boots through the real `StartClusterWithOptions`. It asserts a nil Cluster, an error carrying this OS's own bind text (derived by a second listen, `assertUserPortBindFailure` at `:458`), no "timeout waiting for", and an elapsed time under half the readiness timeout.
  - `TestStartControllerForeignReadyDoesNotMaskStartError` (`:309`) puts a foreign 200 on the port and drives `startController` directly.
  - `TestAwaitControllerStart` (`:370`) pins the resolver with four subtests: a Start error ends the wait while readiness is pending; readiness passes through as nil, and as its own timeout error; with both settled the Start error wins on every draw.

### What the slice does not do

These are the remainders (a) to (f) now listed in `P2-HARNESS-003` item 4. Each behaviour is carried from the review as the coordinator handed it over; each locator was verified by reading.

- **(a) The listen/release free-port race stays.** Listener ownership is unchanged: `freeAddr()` still listens, reads the address and closes the listener (`tests/e2e/harness.go:475-482`), so another process can take the port before the daemon binds it. A registration-port failure still ends in `log.Fatalf` (`pkg/server/daemon.go:273-274`). Holding the reserved listeners needs a seam in `pkg/server`. The same reservation pattern sits in `tests/integration/opencode_lifecycle_test.go:155`, `pkg/agent/daemon_version_test.go:343` and `tests/e2e/status_transport_s1_test.go:122-128`.
- **(b) A late Start error is still dropped.** A Start error that lands after the readiness branch's non-blocking look (`tests/e2e/harness.go:594-598`) is dropped. No test covers that ordering.
- **(c) The abandoned readiness goroutine is not bounded.** `waitHTTP` uses `http.DefaultClient`, which has no timeout (`tests/e2e/harness.go:502`). The readiness goroutine left behind on a Start failure is therefore not bounded by the ten-second comment (`:561-564`); it keeps probing to its deadline.
- **(d) A failed controller boot leaves the worker-side servers up.** It returns without `cancel()` or `c.Close()` (`tests/e2e/harness.go:286-288`), so the servers it had started stay up, as the test's own comment says (`tests/e2e/harness_test.go:264-268`). This is pre-existing; the retained boot test now exercises it once per lane-3 run.
- **(e) Two test gaps.** The foreign-200 test holds each 200 back for 2 s (`tests/e2e/harness_test.go:318-322`), so it never exercises an immediate foreign response. The settle-together tie is pinned only at the resolver level (`:420-429`).
- **(f) The integration and agent-test sites are untouched.** `tests/integration/opencode_lifecycle_test.go`, `tests/integration/notify_lifecycle_test.go` and `pkg/agent/daemon_version_test.go` are not in the commit, and no commit after `df9f7cca` has touched `tests/integration` or `pkg/agent`.

### Evidence and its binding

All carried: build-reported, and none of it re-run for this section.

- gofmt clean; `go build` OK; `go vet` OK.
- Full lane 3: `ok` in 184.562 s. `pkg/fixtures`: ok.
- The new tests: 20/20.
- The forced conflict fails in about 6 ms with the bind error. On the boot-site bytes of `87220009` the same test took 10.01 s and showed only the timeout. (The hand-off says "HEAD's boot-site bytes"; HEAD before the commit is the parent.)
- **Binding.** The runs were taken on the working tree at `87220009` plus the four files, and the committed tree is identical (carried). The commit-side half is verified: the parent is `87220009`, the change set is exactly those four files, and the working tree was clean at `decfba79`, so the tree at `decfba79` is the tree at `87220009` plus those four files.
- **Not supplied with the hand-off**, so not recorded as more than the hand-off says: the package scope of `go build` and `go vet`, the command line of the lane-3 run, and how the 20 are composed (the file holds three tests, one with four subtests). No other lane was reported.

### Review limits

- **The review was static only.** No reviewer could re-run a Go command, so the approval rests on reading. Every number under "Evidence" is the build's, not a reviewer's re-run.
- **The outcome is carried, not itemized.** `approve`, four leaves, 0 block, 6 defer, 7 drop. The six defers were not mapped one to one in the hand-off; the remainders (a) to (f) are the coordinator's list of what is still open, not a transcription of the review.
- **What the tests do not show** (read, not run): the boot test returns no Cluster and, by its own comment (`tests/e2e/harness_test.go:264-268`), leaves the worker-side servers it started up for the rest of the binary; the foreign-200 test drives `startController` directly, not a cluster boot; and no test covers a Start error that lands late.

### What is still open

`P2-HARNESS-003` stays `todo` under `Later`, on the coordinator's instruction. The landing does not complete it. Item 4 now reads: two diagnostic slices landed, `df9f7cca` and `decfba79`; the listen/release port race remains unresolved; the rest of what is open is listed as (a) to (f).

| # | What is open | Trigger in the row |
|---|---|---|
| (a) | The listen/release free-port race: listener ownership, a seam in `pkg/server` | `path_touched(pkg/server/daemon.go)`, or the next silent CI death |
| (b) | A Start error landing after the non-blocking look is dropped; no test covers it | `path_touched(tests/e2e/harness.go)`, or a boot that goes ready against a foreign listener and then fails further on |
| (c) | `waitHTTP` on `http.DefaultClient`; the abandoned readiness goroutine is not bounded | `path_touched(tests/e2e/harness.go)`, or a lane-3 run held past its deadline by a probe that is accepted and never answered |
| (d) | A failed controller boot leaves the worker-side servers up | `path_touched(tests/e2e/harness.go)`, or the orphaned servers interfering with a later test |
| (e) | Two test gaps: the delayed foreign 200; the tie pinned only at the resolver | `path_touched(tests/e2e/harness_test.go)`, or the next change to the readiness probe |
| (f) | The integration and agent-test sites are untouched | `path_touched(the file each sits in)` |

The item's own trigger keeps its form, `path_touched(tests/e2e/harness.go)`, or the next silent CI death. The triggers of (a) to (f) are this update's wording, on the coordinator's instruction to list each remainder with its trigger. Three of them, on (b), (c) and (d), name `tests/e2e/harness.go`, the file `decfba79` has just touched, so they read as fired.

### Ledger change in this update

One row, `P2-HARNESS-003`, item 4 of its Notes cell (`docs/planning/backlog.md:92`). Its status, its section, its other five items and the intake disclosure are unchanged. Five passages changed:

1. The head. "diagnostic slice landed as `df9f7cca`: targeted standard-log forwarding only. The listen/release port race and the discarded `Daemon.Start()` errors remain unresolved." became "two diagnostic slices landed: `df9f7cca` (targeted standard-log forwarding only) and `decfba79` (the discarded `Daemon.Start()` errors surfaced at the three e2e boot sites; diagnostics only). The listen/release port race remains unresolved; what else is still open is listed under "Still open" below."
2. Two labels inside the `df9f7cca` paragraph. "Scope held:" became "Scope held in `df9f7cca`:", and "Limits (review findings, non-blocking):" became "Limits of `df9f7cca` (review findings, non-blocking):". The sentences under them, "no `Daemon.Start()` control-flow change" and the overlay-probe limit, are true of that commit and now read as its.
3. "Still owed: hold the reserved listeners …" and "Also owed. Surface returned `Daemon.Start()` errors … stay unchanged." became one "Landed as `decfba79`" passage (the four files, how the error travels, the seam, the three tests, diagnostics only, the validation, the review), followed by "Still open after `decfba79`, each with its trigger." with (a) to (f). The three boot-site pointers at `df9f7cca` (`harness.go:264`, `multiproject_latency_test.go:160`, `status_transport_s1_test.go:132`) went with the passage they belonged to; the integration and agent-test pointers moved into (f).
4. The line-number note. "except the pointers added with the landing, which are at `df9f7cca`" became "except the pointers added with the P5 landing, which are at `df9f7cca`, and those added with the `decfba79` landing, which are at `decfba79`; at `decfba79` the `tests/e2e/harness.go:178` discard site is `:194` and the two `freeAddr()` calls of `:190-197` are at `:211` and `:216`".
5. The trigger. "armed since the P5 slice landed as `df9f7cca`," became "armed since the P5 slice landed as `df9f7cca` and again by `decfba79`,".

Left as written on purpose: the "Symptom:", "Cause:" and frequency sentences, which are true at `0ad6a10`; the rest of the `df9f7cca` landing description; "Validation plan per item is NOT stated at intake", which still describes the intake; and the grouping sentence.

### Commit sequence for this update

The ledger alone, then this record, as the `backlog` skill's rule requires: the ledger travels in a backlog-only commit and nothing else rides in it. The normalizer's `--check` exits 0 with `Pending file updates: none` before and after the ledger edit, so there is no archive-companion commit this time.

1. `docs/planning/backlog.md` alone: pending.
2. `docs/checkpoints/2026-12-08-out-of-lane-chat-ui-closeout.md` alone: pending.

The P5 update's own sequence (its lines 369–374) is history and is not re-derived here, beyond one fact: this record is tracked, and its last commit is `6297770`.

### Verification (this section)

Commands ran in the session that wrote this section, read-only, against the working tree at `decfba79` plus the ledger edit and this section.

| Claim | Verifying command/output | Verified |
|---|---|---|
| The commit, its parent, its subject | `git rev-parse HEAD` → `decfba79938679e5ee0b992df26ad7c5236a1928`; `git show --stat --format=%H%n%P%n%ci%n%ai%n%s%n%b decfba79` → that SHA, parent `872200091fcf89be8e5ba0bce07752d8e5985cce`, the subject above; `git rev-parse --abbrev-ref HEAD` → `main` | yes |
| `df9f7cca` is an ancestor | `git merge-base --is-ancestor df9f7cca decfba79` → `exit=0` | yes |
| Author and committer date; the host clock | the `%ci` and `%ai` fields of the same `git show` → `2026-12-10 14:23:59 +0700`, both; `date -Iseconds` → `2026-12-10T14:28:38+07:00` | yes |
| Files and line counts | `git show --numstat --format=%h decfba79` → `105 6 tests/e2e/harness.go`, `233 0 tests/e2e/harness_test.go`, `1 2 tests/e2e/multiproject_latency_test.go`, `1 2 tests/e2e/status_transport_s1_test.go`; the `--stat` → 4 files changed, 340 insertions, 10 deletions | yes |
| No boot site discards `Daemon.Start()` under `tests/e2e/` | Grep `\.Start\(\)` over `tests/e2e/*.go` → 7 hits: the comment at `harness.go:542`, `startErr <- d.Start()` at `:571`, four agent starts (`harness.go:303`, `multiproject_latency_test.go:182`, `notify_central_test.go:232`, `notify_ingest_test.go:295`) and `foreign.Start()` at `harness_test.go:327` | yes |
| The three boot sites and their messages | `Read` → `startController(…)` at `harness.go:286` (returning `controller did not come up: %w` at `:287`), `multiproject_latency_test.go:161` (`cancel()` at `:162`, `mp controller did not come up: %v` at `:163`), `status_transport_s1_test.go:132` (`s1 controller did not come up: %v` at `:133`) | yes |
| How the error travels; the named timeout | `Read tests/e2e/harness.go:530-607` → `controllerReadyTimeout = 10 * time.Second` at `:534`; `startController` at `:569-577`; `awaitControllerStart` at `:589-601`, its non-blocking look at `:594-598`; `userPortStartFailure` at `:605-607` | yes |
| The test-only seam | `Read tests/e2e/harness.go:196-219`; Grep `withPinnedUserAddr` over `tests/e2e/*.go` → the definition at `harness.go:175`, comments at `:104`, `:169`, `:206` and `harness_test.go:252`, one call at `harness_test.go:273`; Grep `userAddr string` → `harness.go:105` | yes |
| The three retained tests | `Read tests/e2e/harness_test.go:245-468` → the tests at `:269`, `:309`, `:370`; the subtests at `:398`, `:408`, `:414`, `:420`; the 2 s hold at `:318-322`; the orphan note at `:264-268`; `holdUserPort` at `:436`; `assertUserPortBindFailure` at `:458` | yes (read; not run) |
| The remainders' locators | `Read` → `freeAddr()` at `harness.go:475-482` (`defer l.Close()` at `:480`); `http.DefaultClient.Do` at `:502`; the ten-second comment at `:561-564`; `log.Fatalf` at `pkg/server/daemon.go:274` | yes (the lines; each behaviour is carried) |
| The integration and agent-test sites are untouched | `git log --oneline df9f7cca..decfba79 -- tests/integration pkg/agent` → no output; the four paths of the commit are all under `tests/e2e/` | yes |
| Four dated pointers still hold | Grep → `TestNotifyFeedConcurrentPullsCoexistWithTunnelTraffic` at `tests/e2e/notify_feed_test.go:436`; `filterStdLog()` at `harness.go:194` and `multiproject_latency_test.go:121`; `freeAddr()` at `status_transport_s1_test.go:122` and `:126`. The rest are bound to their commits in the row's line-number note | yes (those four) |
| The evidence bytes equal the committed tree | that the runs were taken on `87220009` plus the four files, and that the committed tree is identical | no — carried (the S5 build's report); the commit-side half is verified in the rows above |
| gofmt, `go build`, `go vet`, full lane 3 in 184.562 s, `pkg/fixtures` ok, the new tests 20/20, about 6 ms, 10.01 s | the S5 build's report as handed over | no — carried; not re-run |
| Review `approve`, four leaves, 0 block, 6 defer, 7 drop; static only | coordinator hand-off | no — carried; not itemized |
| The normalizer baseline | `--check` before the edit → exit 0, `Now: 1 active rows`, `Next: 4`, `Later: 28`, `Done kept in main backlog: 12`, `2026-q4: 12 done`, `Pending file updates: none` | yes |
| The ledger row after the edit | `--check` → exit 0 with the same counts and `Pending file updates: none`; `git diff --numstat` → `1 1 docs/planning/backlog.md`; Grep `P2-HARNESS-003` → `docs/planning/backlog.md:92`, `todo` under `Later` | yes |
| The line numbers cited under "Superseded passages" | Grep `Start\(\)` on this file → lines 349, 385, 412, 415, 422, 424, 428, 444; `Read` → line 198 and line 414, and the file ended at line 464 | yes |
| This record is tracked | `git log --oneline -4 -- docs/checkpoints/2026-12-08-out-of-lane-chat-ui-closeout.md` → `6297770`, `9bb7031` | yes |
| The tree at this update | `git --no-optional-locks status --porcelain` at the start → no output: clean, nothing dirty, this session's or foreign; at the end → ` M docs/planning/backlog.md` and ` M docs/checkpoints/2026-12-08-out-of-lane-chat-ui-closeout.md` | yes |

### Findings and contradictions (this section)

- **The heading's date was one day early as ordered.**: the section was ordered as "S5 landing update (2026-12-09)"; the commit is dated 2026-12-10 14:23:59 +0700, in UTC as well as locally, and this section was written on 2026-12-10. The heading has since been corrected to the commit's day, 2026-12-10, and the note under "Dates" says so. source=the `%ci` and `%ai` fields of `git show`, `date -Iseconds`; confidence=high; type=fact
- **The ledger row moved down one line.**: the P5 update cites `docs/planning/backlog.md:91`; the row is at line 92 now, with `P2-WEB-062` at line 91. source=Grep `P2-HARNESS-003` over `docs/planning`, and the T5 record's "in `Later` after `P2-WEB-061`" (`docs/checkpoints/2026-12-09-t5-authored-projection-closeout.md:208`); confidence=high; type=fact
- **"HEAD's boot-site bytes" was read as the parent's.**: the hand-off says the same test took 10.01 s on HEAD's boot-site bytes; HEAD before the commit is `87220009`, the parent, and the hand-off's tree binding is "`87220009` plus the four files". source=the hand-off and the `%P` field; confidence=medium; type=inference
- **The triggers of (a) to (f) are this update's wording.**: the hand-off lists what remains and asks for a trigger on each; the row's vocabulary, `path_touched` or an event, was applied. Three name a file the landing itself touched. source=the hand-off and the row's other items; confidence=medium; type=fact
- **Contradictions between the hand-off and the tree: none** in the commit, the parent, the files and the line counts. One outside them: the heading's date (the first item).
