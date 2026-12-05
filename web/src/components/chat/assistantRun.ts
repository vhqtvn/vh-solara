// assistantRun — PURE, import-free policy for the assistant-run grouping
// (design O3) and the Step chip labels. See docs/ai/chat-activity-grouping.md.
//
// WHY A SEPARATE MODULE: this is the ONLY run-membership authority (hazard H1).
// OpenCode stamps every assistant row with the REQUIRED message-level
// `parentID` (= the user row it answers) and splits ONE logical turn into
// several rows whenever the model continues after a tool round-trip. The Go
// side passes those bytes through verbatim; the SPA alone decides that
// contiguous same-parentID rows read as ONE Assistant block.
//
// WHY IMPORT-FREE: the label helpers mirror `usage.ts fmtTok` locally instead
// of importing it. `usage.ts` pulls the sync + models module graph, and the
// header's token basis (`messageMeta.costLabel`: input+output) is deliberately
// NOT unified with the Step chip's (explicit buckets, never `total`) — two
// vocabularies for two different questions (D4).

export type RunPosition = "standalone" | "head" | "continuation";

export interface RunSlot {
  /** The row's DISCLOSURE key — the one identity of the disclosure state it
   *  renders under: `p:<parentID>` for an assistant row that carries a
   *  parentID, `m:<message id>` for every other row. Nothing else.
   *
   *  WHY NOTHING ELSE (obligation d — "stable run key = parentID"): the key
   *  of a turn must not change, whatever happens to the list. Every key that
   *  was derived from MEMBERSHIP was a re-key trace waiting to happen — the
   *  run's first message id (changes on an older-row prepend and on a head
   *  removal), the run's visible ordinal (changes when an earlier same-parent
   *  segment loads above it), and a minted-then-carried number (three commit
   *  reviews each found a new ordering in which the wrong block kept or took
   *  a key, and a collapsed turn silently re-expanded). A row's parentID
   *  cannot change, so NO membership churn — prepend, head removal, evict +
   *  rehydrate, split, merge, session switch — can re-key a collapsed turn.
   *  `computeRuns` is therefore a pure function of the list: there is no
   *  memory, nothing is minted, nothing is carried.
   *
   *  CONSEQUENCE, BY DESIGN: the non-contiguous groups of ONE turn — split
   *  by a boundary row such as a compaction summary, an error or a
   *  never-started row — share ONE disclosure state. Each contiguous group
   *  still renders its own control (position / index / size are per group);
   *  toggling any of them toggles every group of the turn. A turn whose
   *  separated blocks move together is the simpler, predictable trade against
   *  per-block independence (AGENTS.md: the simpler boundary; deterministic
   *  over "smart"). */
  key: string;
  position: RunPosition;
  /** 0-based index within the CONTIGUOUS group (0 for a standalone row and for the head). */
  index: number;
  /** Rows in the contiguous group (1 for a standalone row and for a single-row run). */
  size: number;
}

/** A run spanning more than one row: its head hoists the single control into
 *  the row chrome (outside Deferred) so the control is reachable even when the
 *  head row's body is not mounted or carries no activity group (obligation e). */
export function isMultiRow(slot: RunSlot): boolean {
  return slot.position !== "standalone" && slot.size > 1;
}

/** The run-level context one row renders under — built by ChatView from the
 *  row's slot plus the run facts, carrying the disclosure state of the row's
 *  TURN (shared by every group of that turn — see RunSlot.key). */
export interface RunView {
  slot: RunSlot;
  /** step-starts in the run's EARLIER rows → run-wide step numbering. */
  stepBase: number;
  /** The run has at least one activity group (tracked for multi-row runs —
   *  the only rows that need it from above their own body). */
  hasActivity: boolean;
  /** The run's total activity rows (tools + reasoning across all its rows). */
  count: number;
  /** The turn's disclosure state (ChatView-owned; default expanded). */
  open: boolean;
}

/** The context of a row outside any assistant run: one standalone row,
 *  expanded, nothing hoisted. The default for a bare `<MessageParts>` (no
 *  ChatView run context — e.g. a component mounted directly in a test). */
export const STANDALONE_RUN: RunView = Object.freeze({
  slot: Object.freeze({ key: "m:", position: "standalone", index: 0, size: 1 }) as RunSlot,
  stepBase: 0,
  hasActivity: false,
  count: 0,
  open: true,
});

/** A row joins a run iff it is an assistant row carrying a non-empty
 *  message-level parentID and nothing that makes it a boundary:
 *  - `info.error` (covers the never-started refinement, which is error-based);
 *  - `info.summary === true` — a compaction summary row (H1-ADV-1).
 *  Child sessions are separate transcripts (separate `messages[sessionID]`
 *  lists), so they are never flattened into a parent run. */
export function isRunEligible(info: any): boolean {
  if (!info || info.role !== "assistant") return false;
  const pid = info.parentID;
  if (typeof pid !== "string" || pid === "") return false;
  if (info.error) return false;
  if (info.summary === true) return false;
  return true;
}

/** The disclosure key of a row (see RunSlot.key): `p:<parentID>` for an
 *  assistant row that carries a non-empty parentID — run member or boundary
 *  row alike — and `m:<message id>` for every other row (a user row, a legacy
 *  assistant row without parentID). Depends on the row ALONE, never on its
 *  neighbours: that is what makes it un-re-keyable. */
export function disclosureKey(m: any): string {
  const info = m?.info;
  const pid = info?.parentID;
  return info?.role === "assistant" && typeof pid === "string" && pid !== "" ? "p:" + pid : "m:" + String(m?.id);
}

/** Membership for an ordered transcript: a run is a maximal run of CONTIGUOUS
 *  eligible rows with the same parentID. A non-assistant row, a parentID
 *  change, an error-bearing / never-started row, a compaction summary row, or
 *  a row without parentID ends the run (D1/D7). Purely positional — call it on
 *  every list change so removal / revert / prepend recompute membership.
 *
 *  Pure and STATELESS: the same list always yields the same slots. The key of
 *  a row is its parentID (obligation d), so membership churn can change which
 *  rows form a group — never the disclosure state they read. */
export function computeRuns(messages: readonly any[] | undefined | null): RunSlot[] {
  const list = messages || [];
  const out: RunSlot[] = new Array(list.length);
  let i = 0;
  while (i < list.length) {
    const m = list[i];
    const key = disclosureKey(m);
    if (!isRunEligible(m?.info)) {
      out[i] = { key, position: "standalone", index: 0, size: 1 };
      i++;
      continue;
    }
    const parentID: string = m.info.parentID;
    let j = i + 1;
    while (j < list.length && isRunEligible(list[j]?.info) && list[j].info.parentID === parentID) j++;
    fill(out, i, j, key);
    i = j;
  }
  return out;
}

function fill(out: RunSlot[], i: number, j: number, key: string): void {
  const size = j - i;
  for (let k = i; k < j; k++) {
    out[k] = { key, position: k === i ? "head" : "continuation", index: k - i, size };
  }
}

/** The ONE writer of the disclosure state — ChatView's `runOpen` record, keyed
 *  `<list-owning session id>|<RunSlot.key>`. Absent reads EXPANDED (the
 *  default), so an entry exists ONLY while its turn is collapsed: collapsing
 *  stores `false`, expanding REMOVES the entry (a `true` is never stored). The
 *  record therefore holds exactly the currently-collapsed turns instead of
 *  accumulating one entry per toggled turn.
 *
 *  WHY IT PRUNES BY VALUE AND NEVER BY MEMBERSHIP: nothing here reads the
 *  transcript. A stored collapse is dropped by exactly one event — the user
 *  expanding that turn — so it survives every trace the key survives (see
 *  RunSlot.key: prepend, head removal, revert, split, merge, evict +
 *  rehydrate, session switch and back). The cost, accepted: a collapsed turn
 *  of a session that is off screen keeps its entry until the view unmounts —
 *  that entry IS what "collapsed on A, switch to B and back" is made of.
 *  Pure: `prev` is never mutated. */
export function toggleRunOpen(prev: Record<string, boolean>, key: string): Record<string, boolean> {
  if (prev[key] === false) {
    const next = { ...prev };
    delete next[key];
    return next;
  }
  return { ...prev, [key]: false };
}

/** Rows disclosed by an Activity group: tools + reasoning. Step chips are
 *  bookkeeping markers, not activity, so they never inflate the count. */
export function activityCount(parts: readonly any[] | undefined): number {
  let n = 0;
  for (const p of parts || []) if (p?.type === "tool" || p?.type === "reasoning") n++;
  return n;
}

// --- Step chips ---------------------------------------------------------------

export function isStepPart(p: any): boolean {
  return p?.type === "step-start" || p?.type === "step-finish";
}

/** Number of step-start markers in a row (0 / 1 / N step pairs — D3). */
export function countStepStarts(m: any): number {
  let n = 0;
  for (const pid of m?.partOrder || []) if (m.parts?.[pid]?.type === "step-start") n++;
  return n;
}

/** Run-wide step numbering: each step-start increments from `base` (the
 *  step-starts of the run's EARLIER rows); a step-finish takes the number of
 *  the step it closes. An orphan step-finish gets no number — the label
 *  degrades to a bare "Step", never to nothing. Orphan = no step is open when
 *  the finish arrives: no step-start precedes it, or the step it would close
 *  was already closed. The finish that consumes a step clears the open-step
 *  index, so a REPEATED step-finish is numberless instead of repeating the
 *  previous number (degraded input only — upstream pairs start and finish, so
 *  healthy input numbers exactly as before). */
export function indexSteps(m: any, base = 0): Map<string, number> {
  const out = new Map<string, number>();
  let n = base;
  let open: number | null = null;
  for (const pid of m?.partOrder || []) {
    const p = m.parts?.[pid];
    if (!p) continue;
    if (p.type === "step-start") {
      n++;
      open = n;
      out.set(pid, n);
    } else if (p.type === "step-finish" && open !== null) {
      out.set(pid, open);
      open = null;
    }
  }
  return out;
}

/** The row's LAST step marker (by partOrder) — the single place the row's
 *  elapsed is rendered. null when the row has no step marker at all (then no
 *  elapsed chip exists; the header keeps its own time/cost metrics). */
export function lastStepPartId(m: any): string | null {
  const order: string[] = m?.partOrder || [];
  for (let i = order.length - 1; i >= 0; i--) {
    const pid = order[i];
    if (isStepPart(m.parts?.[pid])) return pid;
  }
  return null;
}

function finite(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : NaN;
}

/** Mirror of usage.ts fmtTok (see the module header for why it is mirrored,
 *  not imported): "1.2k" / "900k" / "1.0M" / "340". */
export function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return `${n}`;
}

/** Row elapsed wording — the same "5s" / "490m 16s" vocabulary the Thinking
 *  row and the working verb already use. Static: no live ticking (D5). */
export function fmtElapsed(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

/** The elapsed tail for a row's LAST step marker — the VISIBLE text, one
 *  wording for every row shape (ARG-6): `elapsed X` | `running`. The figure
 *  is the message's (`info.time.created → info.time.completed`, one assistant
 *  message = one row), never a single step's duration, so a row that holds
 *  several step pairs reads exactly like a row with one (the former `round
 *  elapsed` prefix is retired — operator decision D1, 2026-12-05). The scope
 *  word lives in the tail's TOOLTIP, `elapsedTailTitle` below (ARG-15), not in
 *  the visible text.
 *  - completed: `elapsed X` from info.time.created → info.time.completed;
 *  - no completion yet and NOT settled (the live tail): `running`;
 *  - no completion but settled (a mid-history orphan — presentation-settled by
 *    position): null — the true duration is unknown, so nothing is claimed;
 *  - completed < created (clock skew): null — unknown, not fabricated.
 *  NOTE `time.completed` has several writers (OpenCode's processor cleanup
 *  plus three synthesized-completion writers) — enumerated in
 *  docs/ai/chat-activity-grouping.md. This helper is writer-agnostic: it
 *  reports the stamp, whichever writer set it (hazard H2). */
export function rowElapsedTail(info: any, settled: boolean): string | null {
  const t = info?.time;
  const created = finite(t?.created);
  const completed = finite(t?.completed);
  if (!Number.isNaN(completed) && !Number.isNaN(created)) {
    if (completed < created) return null;
    return `elapsed ${fmtElapsed(completed - created)}`;
  }
  return settled ? null : "running";
}

/** An elapsed tail and its tooltip as one value: `text` is what the chip
 *  shows (the tail `rowElapsedTail` returned), `title` is the tail's tooltip —
 *  what the app's own tooltip bubble says when the tail is hovered
 *  (`PartMarker` writes it to the span's `data-tip`, never a native `title`;
 *  the field keeps its name). */
export interface StepTail {
  text: string;
  title: string;
}

/** The TOOLTIP of an elapsed tail — the one place the scope word lives
 *  (operator decision D1, 2026-12-05; invariant ARG-15): the chip's visible
 *  text stays `elapsed X` | `running`, and the hover text alone names the
 *  scope — one assistant message (one row), never a single step:
 *  `message elapsed` when the row is settled, `message running` in flight.
 *  Never empty and never a copy of the visible text. It rides the app's own
 *  tooltip (`data-tip`, web/src/components/Tooltip.tsx). */
export function elapsedTailTitle(tail: string): string {
  return tail === "running" ? "message running" : "message elapsed";
}

export interface StepLabelContext {
  /** Run-wide step number; omitted when unknown (degraded). */
  index?: number;
  /** Elapsed tail (`running` | `elapsed X`) — ONLY for the row's elapsed
   *  carrier (its last step marker); omitted/null everywhere else. The
   *  context carries NO row-shape flag: the visible wording is the same for
   *  a row with one or several step pairs (ARG-6). */
  elapsed?: string | null;
}

function pos(v: unknown): number {
  const n = finite(v);
  return n > 0 ? n : 0;
}

/** `tokens.cache` is nested upstream (`{read, write}`); some producers emit
 *  flat `cache_read` / `cache_write` keys. Recognise both — nested wins. */
function cacheBuckets(t: Record<string, unknown>): { read: number; write: number } {
  const nested = t.cache;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const c = nested as Record<string, unknown>;
    const read = pos(c.read);
    const write = pos(c.write);
    if (read || write) return { read, write };
  }
  return { read: pos(t.cache_read), write: pos(t.cache_write) };
}

function withElapsed(head: string, ctx: StepLabelContext): string {
  const tail = ctx.elapsed;
  if (!tail) return head;
  return `${head} · ${tail}`;
}

/** The Step chip text — the ONLY source of Step chip wording (hazard H4).
 *  EXPLICIT buckets only: input / output / reasoning, cache read + cache write
 *  labelled separately; buckets > 0 only. `tokens.total` is NEVER read and no
 *  cross-step or per-run sum exists (D4).
 *  DEGRADED INPUT (explicit fallback, obligation f): a missing / non-object /
 *  all-zero / garbage `tokens` yields the bare `Step` (+ number when known);
 *  an unknown step number is omitted. The label is ALWAYS non-empty (INV-7). */
export function stepChipLabel(part: any, ctx: StepLabelContext = {}): string {
  const c = ctx || {};
  const head = c.index ? `Step ${c.index}` : "Step";
  if (!part || part.type !== "step-finish") return withElapsed(head, c);
  const raw = part.tokens;
  const t = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const segs: string[] = [];
  const push = (label: string, v: unknown) => {
    const n = pos(v);
    if (n) segs.push(`${label} ${fmtTok(n)}`);
  };
  push("in", t.input);
  push("out", t.output);
  push("reasoning", t.reasoning);
  const cache = cacheBuckets(t);
  if (cache.read) segs.push(`cache read ${fmtTok(cache.read)}`);
  if (cache.write) segs.push(`cache write ${fmtTok(cache.write)}`);
  return withElapsed(segs.length ? `${head} · ${segs.join(" · ")}` : head, c);
}
