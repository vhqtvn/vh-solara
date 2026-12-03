---
research_question: |
  Justify vh-solara's per-turn "tok/s" algorithm: a PURE output decode rate
  (tokens.output / union of text-part decode intervals) replacing the old
  full-turn average. Cite the upstream sst/opencode sources that make
  TextPart.time the only decode-proximate timing and explain the Anthropic
  reasoning-inclusive numerator caveat.
scope: |
  Read-only citation packet against upstream sst/opencode (TS/Bun + Effect).
  No repo files modified by this packet; it backs the implementation in
  web/src/usage.ts (turnStats) and tests in web/tests/unit/usage.test.ts.
confidence: HIGH — wire shapes + processor behavior confirmed against upstream source; the Anthropic numerator caveat is a documented provider limitation, not fixable from the wire.
date: 2026-07-15
time_sensitive: STABLE — upstream sst/opencode session/processor/llm logic; revisit if TextPart.time shape or getUsage() reasoning subtraction changes upstream.
source_policy: |
  Upstream sst/opencode repo paths (cited inline below) are the primary
  sources. vh-solara forwards this JSON untouched (pkg/state/store.go), so the
  frontend reads the same shapes the daemon emits.
artifact_type: sources
---

# opencode tok/s — decode-rate algorithm source packet

## Decision (implemented in web/src/usage.ts)

```
tokPerSec = tokens.output / (unionDuration(text-part [time.start, time.end]) / 1000)
```

- **Denominator** = union (merge overlapping) of ONLY text-part intervals for
  the turn. Excludes TTFT, tool/shell/subagent `state.time`, and reasoning-part
  `time` intervals.
- TTFT is unchanged: `max(0, firstTextOrReasoningPart.time.start − info.time.created)`.
- Fail closed (null) when: no valid text interval, a text part has `start` but
  no `end` (decode not finalized), or zero-duration parts leave the union at 0.

## Why TextPart.time is the decode boundary

`sst/opencode` is TS/Bun + Effect. Text-part `time.start/end` are set via
`Date.now()` at live AI-SDK stream events:

- **`packages/opencode/src/session/processor.ts`** — the stream processor. The
  `text-start` / `text-end` (and `reasoning-*`) cases stamp `time.start`/`.end`
  with `Date.now()` as live `fullStream` events arrive. `[start, end]` brackets
  first→last decoded token; `end − start` is a faithful decode-active duration
  (network latency cancels inside the duration). Events are live, not buffered.

- **`packages/opencode/src/session/llm.ts`** — drives the live `fullStream` via
  `Stream.fromAsyncIterable`, so the per-part time stamps are emitted as tokens
  decode, not after the turn completes.

- **`packages/opencode/src/session/llm/ai-sdk.ts`** — maps AI-SDK `Usage` into
  the wire `tokens` the daemon forwards.

No provider-level decode timing exists (no first/last-token or decode-duration
field anywhere on the wire). Per-part text time is the ONLY decode-proximate
timing available — this is why the algorithm uses it.

## Why v2 KEEPS per-part time (correcting a stale comment)

The old `web/src/usage.ts` comment claimed "v2 schema drops per-part time".
That is WRONG and has been corrected. Upstream v2 KEEPS per-part `time`:

- **`packages/core/src/session/legacy.ts`** — `SessionLegacy` (the v2 path):
  `TextPart.time` (optional `end`) and `ReasoningPart.time` (required) are
  preserved on the wire. So both TTFT and the decode-rate denominator remain
  valid against v2.

## Wire `tokens.output` is already visible-only — EXCEPT Anthropic

- **`packages/opencode/src/session/session.ts`** — `getUsage()` computes
  `output = outputTokens − reasoningTokens` before exposing `tokens.output`, so
  for providers that break out reasoning, the wire numerator is visible output
  only.

- **`packages/llm/src/schema/events.ts`** — the `Usage` class. **Anthropic does
  NOT break out reasoning** as a separate token bucket, so for Anthropic-only,
  `tokens.output` includes reasoning and there is no way to separate it from
  the wire alone. This is a NUMERATOR caveat (documented in code), not a
  denominator problem — the decode-rate denominator is still the pure text
  window.

## Wire shapes (confirmed, consumed defensively in usage.ts via `(part as any)`)

- Assistant message: `info.time.{created,completed}`; `info.tokens.{output,reasoning}`.
- Text part: `part.time.{start,end}` (both numbers, ms epoch).
- Reasoning part: `part.time.{start,end}`.
- Tool part: `part.state.time.{start,end}` (tool/shell/subagent all use this;
  shell = `tool:"bash"`, subagent = `tool:"task"`).

The daemon (`pkg/state/store.go`) forwards all of this raw and untouched; the
frontend reads past its typed envelope exactly the way the prior code did.

---

## Re-validation note (2026-12-03, against `opencode v1.18.14`)

> **Provenance:** Read-only source re-validation performed 2026-12-03 against
> upstream `opencode` tag **`v1.18.14`** (commit
> `65cf14df16c191f3e9684f0d9a8bae69103ced6d`, matching `opencodeValidatedTag` in
> `pkg/opencode/db.go:50`). No upstream or repo code was executed. Original
> 2026-07-15 packet text above is preserved verbatim.

### Tag omission in original packet

The original 2026-07-15 citations above carry **no upstream tag or commit**. All
six cited paths were checked against tag `v1.18.14` (`65cf14df`) below:

| Original packet citation | Status at `v1.18.14` (`65cf14df`) | Verified `v1.18.14` locator & behavior |
| --- | --- | --- |
| `packages/opencode/src/session/processor.ts` (line 42) | Present | `text-start` (`:486-497`) stamps `time: { start: Date.now() }` (`:493`); `text-end` (`:512-532`) stamps `end = Date.now()` (`:526-527`); `Session.getUsage` called at `:438`. |
| `packages/opencode/src/session/llm.ts` (line 48) | Present | Drives live stream via `Stream.fromAsyncIterable(result.result.fullStream, ...)` at `:373`. |
| `packages/opencode/src/session/llm/ai-sdk.ts` (line 52) | Present | `usage(value)` (`:44-65`) normalizes AI-SDK `event.usage` / `event.totalUsage` into `@opencode-ai/llm` `Usage` on `LLMEvent.stepFinish` (`:105`) and `LLMEvent.finish` (`:116`), which `processor.ts:438` feeds into `Session.getUsage()` (`packages/opencode/src/session/session.ts:338-407`) to produce wire `tokens`. |
| `packages/core/src/session/legacy.ts` (line 64) | **Absent (renamed)** | Renamed in upstream commit `83452558f7` ("refactor(core): move v1 schemas into core (#30473)", 2026-06-02) to **`packages/core/src/v1/session.ts`** (`export * as SessionV1`, `:1`), which re-exports `ReasoningPart` (`:26`) and `TextPart` (`:36`) from `@opencode-ai/schema/session-v1` → **`packages/schema/src/v1/session.ts`** (`TextPart` `:102-116` with optional `time: { start, end? }`; `ReasoningPart` `:118-128` with required `time: { start, end? }`). Per-part `time` preservation holds. |
| `packages/opencode/src/session/session.ts` (line 71) | Present | `export const getUsage` (`:338-407`); computes `output: safe(outputTokens - reasoningTokens)` at `:373`. |
| `packages/llm/src/schema/events.ts` (line 76) | Present | `export class Usage` (`:51-71`, `visibleOutputTokens` at `:67-69`); docblock (`:37-41`) documents Anthropic's non-breakout of `reasoningTokens` from `output_tokens`. |

### Findings

- **Single stale path at `v1.18.14` (`packages/core/src/session/legacy.ts`):**
  source=`opencode` tag `v1.18.14` (`65cf14df`) + upstream commit `83452558f7`,
  confidence=high, type=fact. Replaced by `packages/core/src/v1/session.ts`
  (re-exporting `packages/schema/src/v1/session.ts:102-128`); wire-shape
  substance is unchanged.
- **`packages/opencode/src/session/llm/ai-sdk.ts` is present at `v1.18.14`:**
  source=`opencode` tag `v1.18.14` (`65cf14df`), confidence=high, type=fact.
  Note that line 52 of the original packet compresses a two-hop mapping
  (`ai-sdk.ts:44-65` normalizes AI-SDK usage to `@opencode-ai/llm` `Usage`;
  `session.ts:338-407` `getUsage()` produces wire `tokens`).
- **Substance of the decode-rate algorithm remains intact at `v1.18.14`:**
  source=`opencode` tag `v1.18.14` (`65cf14df`), confidence=high, type=fact.

### Contradictions

- **2026-12-03 intake premise vs `v1.18.14` source:** A 2026-12-03 study
  reported both `packages/opencode/src/session/llm/ai-sdk.ts` and
  `packages/core/src/session/legacy.ts` as absent at `v1.18.14` (and cited
  packet lines `:83-92`, which are actually the `## Wire shapes` section).
  Direct inspection of tag `v1.18.14` (`65cf14df`) resolves this: only
  `packages/core/src/session/legacy.ts` (packet line 64) is absent at
  `v1.18.14`; `packages/opencode/src/session/llm/ai-sdk.ts` (packet line 52)
  exists at `v1.18.14`.

*Evidence base only — not active repo policy. Re-validate against any newer
tag if `P2-AGG-013` bumps `opencodeValidatedTag` past `v1.18.14`.*
