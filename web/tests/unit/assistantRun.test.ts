// assistantRun — unit tests for the PURE run-membership + Step-label policy
// (web/src/components/chat/assistantRun.ts). No DOM: the module is import-free,
// so this file stays in the default node environment.
//
// Contract under test (docs/ai/chat-activity-grouping.md):
//   - D1/D7 membership: contiguous assistant rows sharing info.parentID; every
//     barrier (non-assistant row, parentID change, info.error, never-started,
//     compaction summary) splits; no parentID → standalone.
//   - obligation d: the disclosure key is the parentID — `p:<parentID>` for an
//     assistant row that carries one, `m:<message id>` otherwise — and
//     NOTHING else. No memory, nothing minted, nothing carried. (Fix 3: the
//     minted / carried-key design behind fixes 1–2 was itself the defect —
//     three commit reviews each found a new ordering that re-keyed a
//     collapsed turn. The four traces those reviews found are pinned below.)
//   - D3: 0 / 1 / N step pairs; orphan step-finish keeps a (numberless) label.
//   - D4: explicit buckets, cache labelled separately, NEVER `total`, no
//     cross-step sums; nested AND flat cache shapes.
//   - D5: elapsed = info.time.created → completed (`elapsed X`); live →
//     `running`; no ticking.
//   - obligation b/f: row-level elapsed wording — ONE visible wording for
//     every row shape (`elapsed X` | `running`; the `round` prefix is
//     retired, operator decision D1); the scope word lives ONLY in the tail's
//     tooltip (`elapsedTailTitle`: `message elapsed` | `message running`,
//     ARG-15); explicit degraded-input fallback; the label is always
//     non-empty (INV-7).

import { describe, expect, it } from "vitest";
import { fmtTok as fmtTokShared } from "../../src/usage";
import {
  activityCount,
  computeRuns,
  countStepStarts,
  elapsedTailTitle,
  fmtElapsed,
  fmtTok,
  indexSteps,
  isRunEligible,
  isStepPart,
  lastStepPartId,
  rowElapsedTail,
  stepChipLabel,
  toggleRunOpen,
  type RunPosition,
  type RunSlot,
} from "../../src/components/chat/assistantRun";
import * as assistantRun from "../../src/components/chat/assistantRun";

type Info = Record<string, any>;
const asst = (id: string, info: Info = {}, partOrder: string[] = [], parts: Record<string, any> = {}) => ({
  id,
  info: { role: "assistant", time: { created: 1000, completed: 2000 }, ...info },
  partOrder,
  parts,
});
const user = (id: string) => ({ id, info: { role: "user", time: { created: 1000 } }, partOrder: [], parts: {} });

const pos = (rows: any[]) => computeRuns(rows).map((s) => s.position);
const keys = (rows: any[]) => computeRuns(rows).map((s) => s.key);

describe("computeRuns — membership (D1 / D7)", () => {
  it("fuses contiguous same-parentID assistant rows into one run", () => {
    const rows = [user("u1"), asst("a1", { parentID: "u1" }), asst("a2", { parentID: "u1" }), asst("a3", { parentID: "u1" })];
    const slots = computeRuns(rows);
    expect(pos(rows)).toEqual(["standalone", "head", "continuation", "continuation"]);
    expect(slots.map((s) => s.key)).toEqual(["m:u1", "p:u1", "p:u1", "p:u1"]);
    expect(slots.map((s) => s.index)).toEqual([0, 0, 1, 2]);
    expect(slots.map((s) => s.size)).toEqual([1, 3, 3, 3]);
  });

  it("handles an empty / null / undefined transcript", () => {
    expect(computeRuns([])).toEqual([]);
    expect(computeRuns(undefined)).toEqual([]);
    expect(computeRuns(null)).toEqual([]);
  });

  // The key of a row depends on the row ALONE: an assistant row that carries
  // the turn's parentID has the turn's key whether or not it is run-eligible
  // (a boundary row included); only a row without parentID is keyed by its
  // own message id.
  type Barrier = [name: string, rows: any[], wantPos: RunPosition[], wantKeys: string[]];
  const barriers: Barrier[] = [
    ["a user row between (queued input)", [asst("a1", { parentID: "u1" }), user("u2"), asst("a2", { parentID: "u2" })], ["head", "standalone", "head"], ["p:u1", "m:u2", "p:u2"]],
    ["a parentID change", [asst("a1", { parentID: "u1" }), asst("a2", { parentID: "u2" })], ["head", "head"], ["p:u1", "p:u2"]],
    ["an info.error row", [asst("a1", { parentID: "u1", error: { name: "AbortError" } }), asst("a2", { parentID: "u1" })], ["standalone", "head"], ["p:u1", "p:u1"]],
    ["a never-started row (error-based)", [asst("a1", { parentID: "u1", error: { name: "VHSolaraNeverStartedError" } }), asst("a2", { parentID: "u1" })], ["standalone", "head"], ["p:u1", "p:u1"]],
    [
      "a compaction summary row with the SAME parentID (H1-ADV-1)",
      [asst("s1", { parentID: "u1", summary: true, agent: "compaction" }), asst("a2", { parentID: "u1" })],
      ["standalone", "head"],
      ["p:u1", "p:u1"],
    ],
    [
      "a compaction summary row in the MIDDLE of a run",
      [asst("a1", { parentID: "u1" }), asst("s1", { parentID: "u1", summary: true }), asst("a2", { parentID: "u1" })],
      ["head", "standalone", "head"],
      ["p:u1", "p:u1", "p:u1"],
    ],
    ["rows without parentID (legacy)", [asst("a1"), asst("a2", { parentID: "" }), asst("a3", { parentID: 42 })], ["standalone", "standalone", "standalone"], ["m:a1", "m:a2", "m:a3"]],
  ];
  it.each(barriers)("%s never merges across the barrier", (_name, rows, wantPos, wantKeys) => {
    expect(pos(rows)).toEqual(wantPos);
    expect(keys(rows)).toEqual(wantKeys);
  });

  it("isRunEligible names the boundary reasons", () => {
    expect(isRunEligible({ role: "assistant", parentID: "u1" })).toBe(true);
    expect(isRunEligible({ role: "user", parentID: "u1" })).toBe(false);
    expect(isRunEligible({ role: "assistant" })).toBe(false);
    expect(isRunEligible({ role: "assistant", parentID: "" })).toBe(false);
    expect(isRunEligible({ role: "assistant", parentID: "u1", error: { name: "X" } })).toBe(false);
    expect(isRunEligible({ role: "assistant", parentID: "u1", summary: true })).toBe(false);
    // summary is only honored as the literal boolean true — a loose truthy
    // value is not a boundary (deterministic over heuristic).
    expect(isRunEligible({ role: "assistant", parentID: "u1", summary: "yes" })).toBe(true);
    expect(isRunEligible(undefined)).toBe(false);
    expect(isRunEligible(null)).toBe(false);
  });

  it("recomputes membership on removal (a continuation becomes the head)", () => {
    const rows = [asst("a1", { parentID: "u1" }), asst("a2", { parentID: "u1" }), asst("a3", { parentID: "u1" })];
    rows.splice(0, 1); // head removed (revert / delete)
    const slots = computeRuns(rows);
    expect(slots.map((s) => s.position)).toEqual(["head", "continuation"]);
    expect(slots.map((s) => s.size)).toEqual([2, 2]);
  });
});

describe("computeRuns — the disclosure key is the parentID (obligation d)", () => {
  it("a collapsed run keeps its key across an older-row prepend", () => {
    const run = [asst("a1", { parentID: "u1" }), asst("a2", { parentID: "u1" })];
    const before = computeRuns(run)[0].key;
    // Load-older prepends older history (including the run's own user row and
    // possibly earlier rows of the same run).
    const prepended = [user("u0"), asst("a0", { parentID: "u0" }), user("u1"), ...run];
    const after = computeRuns(prepended);
    expect(after[3].key).toBe(before);
    expect(after[3].key).toBe("p:u1");
    // The disclosure state is keyed by that key — the turn's parentID →
    // survives the prepend.
    const state = new Map<string, boolean>([[before, false]]);
    expect(state.get(after[3].key)).toBe(false);
    expect(state.get(after[4].key)).toBe(false);
  });

  it("a collapsed run keeps its key when the HEAD row is removed (never the first message id)", () => {
    const run = [asst("a1", { parentID: "u1" }), asst("a2", { parentID: "u1" }), asst("a3", { parentID: "u1" })];
    const before = computeRuns(run);
    run.splice(0, 1);
    const after = computeRuns(run);
    expect(after[0].key).toBe(before[0].key);
    expect(after[0].position).toBe("head");
    expect(after[0].key).not.toBe("m:a2");
    expect(after[0].key).not.toContain("a1");
  });

  it("rows of DIFFERENT parents, and rows without a parentID, never share a key", () => {
    const rows = [asst("a1", { parentID: "u1" }), user("u2"), asst("a2", { parentID: "u2" }), asst("x1"), asst("x2")];
    expect(keys(rows)).toEqual(["p:u1", "m:u2", "p:u2", "m:x1", "m:x2"]);
    expect(new Set(keys(rows)).size).toBe(5);
  });

  it("the non-contiguous groups of ONE turn (summary rows split it) all carry the turn's ONE key", () => {
    // Realistic upstream: a compaction summary row carries the SAME parentID
    // as the loop rows around it (compaction.ts) and is a boundary — so one
    // turn renders as several separate Assistant blocks. Each block renders
    // its own control, but they are ONE turn and share ONE disclosure state:
    // collapsing one block collapses every block of the turn (by design —
    // see RunSlot.key).
    const rows = [
      asst("a1", { parentID: "u1" }),
      asst("a2", { parentID: "u1" }),
      asst("s1", { parentID: "u1", summary: true }),
      asst("a3", { parentID: "u1" }),
      asst("s2", { parentID: "u1", summary: true }),
      asst("a4", { parentID: "u1" }),
    ];
    expect(pos(rows)).toEqual(["head", "continuation", "standalone", "head", "standalone", "head"]);
    expect(keys(rows)).toEqual(["p:u1", "p:u1", "p:u1", "p:u1", "p:u1", "p:u1"]);
    // Removing a barrier re-fuses the segments — same key before and after.
    rows.splice(2, 1);
    expect(pos(rows)).toEqual(["head", "continuation", "continuation", "standalone", "head"]);
    expect(keys(rows)).toEqual(["p:u1", "p:u1", "p:u1", "p:u1", "p:u1"]);
  });
});

describe("computeRuns — the key cannot change: the pinned traces (obligation d, fix 3)", () => {
  // ChatView's state model, minimised: `runOpen` keyed `<session>|<key>`,
  // default expanded. A trace is a sequence of lists; the turn is collapsed
  // on the first, and after EVERY later list each row of the turn must still
  // resolve to that same state. Keys are read through computeRuns alone —
  // there is no memory to thread, so "before" and "after" are the same call.
  //
  // WHY THESE FOUR: each is a re-key trace a commit review found in the
  // membership-derived key designs this file used to pin (a visible ordinal,
  // then a minted-then-carried number). None of them can be expressed against
  // the current model except as "the key is `p:u1` before and after".
  const A = (id: string) => asst(id, { parentID: "u1" });
  const S = (id: string) => asst(id, { parentID: "u1", summary: true, agent: "compaction" });
  const state = new Map<string, boolean>();
  const keyAt = (rows: any[], i: number) => computeRuns(rows)[i].key;
  const isOpen = (rows: any[], i: number) => state.get(`s1|${keyAt(rows, i)}`) ?? true;
  const collapse = (rows: any[], i: number) => state.set(`s1|${keyAt(rows, i)}`, false);
  const positions = (rows: any[]) => {
    const out: RunPosition[] = [];
    for (const s of computeRuns(rows) as RunSlot[]) out.push(s.position);
    return out;
  };
  // Every assistant row of the turn (parentID u1) — run member or boundary
  // row alike — carries the turn's ONE key; no key carries a minted suffix.
  const expectTurnKey = (rows: any[]) => {
    const slots = computeRuns(rows);
    rows.forEach((m, i) => {
      if (m.info.role === "assistant" && m.info.parentID === "u1") expect(slots[i].key, `key of ${m.id}`).toBe("p:u1");
    });
    expect(slots.some((s) => s.key.includes("#"))).toBe(false);
    return slots;
  };

  it("[trace i — review 1] an older same-parent segment loading above a summary barrier never re-keys the resident: [a3,a4] → [u1,a1,s1,a3,a4]", () => {
    // The key used to be the run's visible ORDINAL (`p:u1`, then `p:u1#1`):
    // the earlier segment took `p:u1` and the unchanged resident — collapsed
    // a moment ago — became `p:u1#1` and silently re-expanded.
    const cold = [A("a3"), A("a4")];
    expectTurnKey(cold);
    collapse(cold, 0);
    expect(isOpen(cold, 1)).toBe(false);

    const loaded = [user("u1"), A("a1"), S("s1"), ...cold];
    const slots = expectTurnKey(loaded);
    expect(slots.map((s) => s.position)).toEqual(["standalone", "head", "standalone", "head", "continuation"]);
    // The resident segment: same key, still collapsed.
    expect(isOpen(loaded, 3)).toBe(false);
    expect(isOpen(loaded, 4)).toBe(false);
    // The newly loaded segment is the SAME turn, so it reads the same state.
    expect(isOpen(loaded, 1)).toBe(false);
  });

  it("[trace ii — review 2] a returning head row behind a new barrier never takes the collapsed run's state away: [a1,a2] → [a2] → [a1,s1,a2]", () => {
    const rows = [A("a1"), A("a2")];
    expectTurnKey(rows);
    collapse(rows, 0);
    rows.shift(); // the head row is reverted
    expectTurnKey(rows);
    expect(isOpen(rows, 0)).toBe(false); // the tail keeps the state
    rows.unshift(A("a1"), S("s1")); // … and the head comes back above a NEW compaction summary
    const slots = expectTurnKey(rows);
    expect(slots.map((s) => s.position)).toEqual(["head", "standalone", "head"]);
    // The run that stayed is still collapsed — the returning row took nothing.
    expect(isOpen(rows, 2)).toBe(false);
    // … and the returning block, being the same turn, reads the same state.
    expect(isOpen(rows, 0)).toBe(false);
  });

  it("[trace iii — review 3] a returning row joining ANOTHER resident block above a barrier never re-keys the collapsed block: [a1,a2] → [a2] → [b,s1,a2] → [a1,b,s1,a2]", () => {
    // The carried-key design resolved blocks that still held a resident row
    // first — but still accepted a RETURNING member's remembered key before a
    // RESIDENT member's. In the last pass the block {a1,b} claimed a1's old
    // key and the unchanged, collapsed block {a2} was minted another one: it
    // silently re-expanded and its state moved to the earlier block.
    const rows = [A("a1"), A("a2")];
    expectTurnKey(rows);
    collapse(rows, 0);
    rows.shift();
    expect(isOpen(rows, 0)).toBe(false);

    rows.unshift(A("b"), S("s1")); // a NEW row of the same turn lands above a new barrier → [b, s1, a2]
    expectTurnKey(rows);
    expect(positions(rows)).toEqual(["head", "standalone", "head"]);
    expect(isOpen(rows, 2)).toBe(false);

    rows.unshift(A("a1")); // … and the reverted head returns on top of it
    const slots = expectTurnKey(rows);
    expect(slots.map((s) => s.position)).toEqual(["head", "continuation", "standalone", "head"]);
    // The collapsed block never re-expanded …
    expect(isOpen(rows, 3)).toBe(false);
    // … and no other block of the turn carries its state off as "its own":
    // all three rows are one turn and read the one collapsed state.
    expect([isOpen(rows, 0), isOpen(rows, 1)]).toEqual([false, false]);
    expect(new Set(keys(rows))).toEqual(new Set(["p:u1"]));
  });

  it("[trace iv] a removed head row that returns (revert → unrevert) finds its run still collapsed: [a1,a2,a3] → [a2,a3] → [a1,a2,a3]", () => {
    const rows = [A("a1"), A("a2"), A("a3")];
    expectTurnKey(rows);
    collapse(rows, 0);
    rows.shift();
    expectTurnKey(rows);
    expect(isOpen(rows, 0)).toBe(false);
    rows.unshift(A("a1"));
    const slots = expectTurnKey(rows);
    expect(slots.map((s) => s.position)).toEqual(["head", "continuation", "continuation"]);
    expect(isOpen(rows, 2)).toBe(false);
  });

  it("evict + rehydrate, a split, a merge and a mid-stream append all resolve to the one state", () => {
    const rows = [A("a1"), A("a2")];
    collapse(rows, 0);
    // Every row leaves (evicted), then the same rows come back (rehydrated).
    expect(computeRuns([])).toEqual([]);
    expectTurnKey(rows);
    expect(isOpen(rows, 1)).toBe(false);
    // A barrier appears inside the run (split) …
    rows.splice(1, 0, S("s1"));
    let slots = expectTurnKey(rows);
    expect(slots.map((s) => s.position)).toEqual(["head", "standalone", "head"]);
    expect([isOpen(rows, 0), isOpen(rows, 2)]).toEqual([false, false]);
    // … and goes again (merge); a continuation streams in below.
    rows.splice(1, 1);
    rows.push(A("a3"));
    slots = expectTurnKey(rows);
    expect(slots.map((s) => s.position)).toEqual(["head", "continuation", "continuation"]);
    expect(rows.every((_m, i) => isOpen(rows, i) === false)).toBe(true);
  });

  it("is pure: the same list always yields the same slots, whatever was computed before or after", () => {
    const rows = [A("a1"), S("s1"), A("a2")];
    const a = computeRuns(rows);
    // An unrelated list computed in between (the old design carried memory
    // across calls — this must leave no trace).
    expect(computeRuns([A("x1"), A("x2")]).map((s) => s.key)).toEqual(["p:u1", "p:u1"]);
    const b = computeRuns(rows);
    expect(b).toEqual(a);
    expect(b).not.toBe(a);
  });

  it("the minted / carried-key machinery is DELETED, not dormant", () => {
    expect((assistantRun as any).createRunKeyMemory).toBeUndefined();
    // One parameter: the list. No memory to pass.
    expect(computeRuns.length).toBe(1);
  });
});

describe("toggleRunOpen — the one writer of the disclosure state (ChatView's `runOpen` record)", () => {
  // ChatView's record, minimised: `<session>|<key>` → boolean, ABSENT = expanded.
  const isOpen = (s: Record<string, boolean>, session: string, key: string) => s[`${session}|${key}`] ?? true;

  it("stores an entry ONLY while its turn is collapsed; expanding REMOVES it — a `true` is never stored", () => {
    const collapsed = toggleRunOpen({}, "s1|p:u1");
    expect(collapsed).toEqual({ "s1|p:u1": false });
    expect(isOpen(collapsed, "s1", "p:u1")).toBe(false);
    const expanded = toggleRunOpen(collapsed, "s1|p:u1");
    expect(expanded).toEqual({});
    expect(Object.prototype.hasOwnProperty.call(expanded, "s1|p:u1")).toBe(false);
    expect(isOpen(expanded, "s1", "p:u1")).toBe(true);
  });

  it("never grows with the turns toggled: 40 turns collapsed then expanded, 25 times over, ends at an EMPTY record", () => {
    // The pre-P2-WEB-059 writer stored the NEW value on every toggle, so a
    // turn toggled open again kept a dead `true`: one entry per toggled turn.
    let s: Record<string, boolean> = {};
    for (let round = 0; round < 25; round++) {
      for (let t = 0; t < 40; t++) {
        s = toggleRunOpen(s, `s1|p:u${t}`);
        expect(Object.keys(s).length).toBe(t + 1); // exactly the currently-collapsed turns
      }
      for (let t = 0; t < 40; t++) {
        s = toggleRunOpen(s, `s1|p:u${t}`);
        expect(Object.keys(s).length).toBe(39 - t); // … one fewer per expand
        expect(Object.values(s).every((v) => v === false)).toBe(true); // never a stored `true`
      }
      expect(s).toEqual({});
    }
  });

  it("toggling one turn never touches another — nor the same disclosure key in ANOTHER session namespace", () => {
    let s = toggleRunOpen({}, "s1|p:u1");
    s = toggleRunOpen(s, "s1|p:u2");
    s = toggleRunOpen(s, "s2|p:u1");
    expect(s).toEqual({ "s1|p:u1": false, "s1|p:u2": false, "s2|p:u1": false });
    s = toggleRunOpen(s, "s1|p:u2");
    expect(s).toEqual({ "s1|p:u1": false, "s2|p:u1": false });
    expect(isOpen(s, "s1", "p:u1")).toBe(false);
    expect(isOpen(s, "s1", "p:u2")).toBe(true);
    expect(isOpen(s, "s2", "p:u1")).toBe(false);
  });

  it("is pure: `prev` is never mutated and a fresh object is always returned (signals diff by reference)", () => {
    const prev: Record<string, boolean> = Object.freeze({ "s1|p:u1": false });
    const collapsed = toggleRunOpen(prev, "s1|p:u2");
    expect(collapsed).not.toBe(prev);
    expect(prev).toEqual({ "s1|p:u1": false });
    const expanded = toggleRunOpen(prev, "s1|p:u1");
    expect(expanded).not.toBe(prev);
    expect(prev).toEqual({ "s1|p:u1": false });
    expect(expanded).toEqual({});
  });

  it("[P2-WEB-059] a stored collapse survives the survival traces through the PRODUCTION writer — keys via computeRuns, state via toggleRunOpen", () => {
    // The pinned traces above use a local Map model; this replays them with the
    // writer ChatView really calls, so "prune by value" is shown to drop
    // nothing a survival trace needs. `A`/`S` answer turn u1.
    const A = (id: string) => asst(id, { parentID: "u1" });
    const S = (id: string) => asst(id, { parentID: "u1", summary: true, agent: "compaction" });
    let s: Record<string, boolean> = {};
    const openIn = (session: string, rows: any[], i: number) => isOpen(s, session, computeRuns(rows)[i].key);
    const toggleIn = (session: string, rows: any[], i: number) => {
      s = toggleRunOpen(s, `${session}|${computeRuns(rows)[i].key}`);
    };

    // [a1, a2] → collapse the turn from its head row.
    let rows = [A("a1"), A("a2")];
    toggleIn("s1", rows, 0);
    expect([openIn("s1", rows, 0), openIn("s1", rows, 1)]).toEqual([false, false]);

    // evict + rehydrate: every row leaves, then the same rows come back.
    expect(computeRuns([])).toEqual([]);
    rows = [A("a1"), A("a2")];
    expect([openIn("s1", rows, 0), openIn("s1", rows, 1)]).toEqual([false, false]);

    // split (a barrier lands inside the run) …
    rows = [A("a1"), S("s1"), A("a2")];
    expect([openIn("s1", rows, 0), openIn("s1", rows, 2)]).toEqual([false, false]);
    // … merge again, then a continuation streams in below.
    rows = [A("a1"), A("a2"), A("a3")];
    expect(rows.every((_m, i) => openIn("s1", rows, i) === false)).toBe(true);

    // Session switch: the OTHER session's turn carries the SAME key (`p:u1`).
    // It reads its own default (expanded); toggling it never touches s1's
    // collapse; and s1 still reads collapsed when its rows are back.
    const other = [user("v0"), A("b1"), A("b2")];
    expect(openIn("s2", other, 1)).toBe(true);
    toggleIn("s2", other, 1);
    expect(openIn("s2", other, 1)).toBe(false);
    expect(openIn("s1", rows, 0)).toBe(false);
    expect(s).toEqual({ "s1|p:u1": false, "s2|p:u1": false });
    toggleIn("s2", other, 1);
    expect(s).toEqual({ "s1|p:u1": false });
    expect(openIn("s1", rows, 2)).toBe(false);
  });
});

describe("step indexing — 0 / 1 / N step pairs (D3)", () => {
  const P = (type: string, extra: Record<string, any> = {}) => ({ id: "x", type, ...extra });
  const msg = (...parts: any[]) => ({
    partOrder: parts.map((p, i) => `p${i}`),
    parts: Object.fromEntries(parts.map((p, i) => [`p${i}`, { ...p, id: `p${i}` }])),
  });

  it("counts step-starts: 0 / 1 / N", () => {
    expect(countStepStarts(msg(P("text")))).toBe(0);
    expect(countStepStarts(msg(P("step-start"), P("step-finish")))).toBe(1);
    expect(countStepStarts(msg(P("step-start"), P("step-finish"), P("step-start"), P("tool"), P("step-finish")))).toBe(2);
    expect(countStepStarts({})).toBe(0);
    expect(countStepStarts(undefined)).toBe(0);
  });

  it("numbers steps from 1 and lets a step-finish take the number of the step it closes", () => {
    const m = msg(P("step-start"), P("step-finish"), P("step-start"), P("step-finish"));
    const idx = indexSteps(m);
    expect([...idx.values()]).toEqual([1, 1, 2, 2]);
  });

  it("continues the numbering from `base` (run-wide: earlier rows of the run)", () => {
    const m = msg(P("step-start"), P("step-finish"));
    expect([...indexSteps(m, 1).values()]).toEqual([2, 2]);
    expect([...indexSteps(m, 7).values()]).toEqual([8, 8]);
  });

  it("an orphan step-finish (no step-start — abort / partial load) gets NO number, never a wrong one", () => {
    const m = msg(P("step-finish", { tokens: { input: 5 } }), P("step-start"));
    const idx = indexSteps(m);
    expect(idx.has("p0")).toBe(false);
    expect(idx.get("p1")).toBe(1);
  });

  it("[P2-WEB-059] a REPEATED step-finish is an orphan too — numberless, never a second copy of the closed step's number", () => {
    // Degraded input only (upstream pairs start / finish). The open-step index
    // used to be never cleared, so the finish AFTER a closed pair took the
    // closed step's number again — a wrong "Step 1" on a marker that closes
    // nothing. Healthy input is unchanged (asserted below, byte for byte).
    const repeated = msg(P("step-start"), P("step-finish"), P("step-finish", { tokens: { input: 7 } }));
    const idx = indexSteps(repeated);
    expect(idx.get("p0")).toBe(1);
    expect(idx.get("p1")).toBe(1);
    expect(idx.has("p2")).toBe(false);
    // The numberless fallback is the degraded-input rule: a bare `Step` that
    // still carries its own buckets — non-empty, never a wrong number (INV-7).
    expect(stepChipLabel(repeated.parts.p2, { index: idx.get("p2") })).toBe("Step · in 7");

    // Unpaired by distance: a late finish after an intervening part.
    const late = msg(P("step-start"), P("step-finish"), P("tool"), P("step-finish"));
    expect([...indexSteps(late).keys()]).toEqual(["p0", "p1"]);
    // Two leading orphans: neither is numbered.
    expect(indexSteps(msg(P("step-finish"), P("step-finish"))).size).toBe(0);

    // HEALTHY INPUT — unchanged by the fix:
    //   pairs still number 1 / 1 / 2 / 2 …
    const pairs = msg(P("step-start"), P("step-finish"), P("tool"), P("step-start"), P("step-finish"));
    expect([...indexSteps(pairs).values()]).toEqual([1, 1, 2, 2]);
    //   … an in-flight trailing start stays open and numbered …
    const inFlight = msg(P("step-start"), P("step-finish"), P("step-start"));
    expect([...indexSteps(inFlight).values()]).toEqual([1, 1, 2]);
    //   … the numbering continues from `base` …
    expect([...indexSteps(pairs, 7).values()]).toEqual([8, 8, 9, 9]);
    //   … and a pair AFTER an orphan still gets its own number.
    const afterOrphan = msg(P("step-start"), P("step-finish"), P("step-finish"), P("step-start"), P("step-finish"));
    const after = indexSteps(afterOrphan);
    expect(afterOrphan.partOrder.map((pid) => after.get(pid))).toEqual([1, 1, undefined, 2, 2]);
  });

  it("finds the row's LAST step marker (the elapsed carrier) and isStepPart", () => {
    expect(lastStepPartId(msg(P("step-start"), P("text")))).toBe("p0");
    expect(lastStepPartId(msg(P("step-start"), P("step-finish")))).toBe("p1");
    expect(lastStepPartId(msg(P("text")))).toBeNull();
    expect(lastStepPartId({})).toBeNull();
    expect(lastStepPartId(undefined)).toBeNull();
    expect(isStepPart({ type: "step-start" })).toBe(true);
    expect(isStepPart({ type: "step-finish" })).toBe(true);
    expect(isStepPart({ type: "tool" })).toBe(false);
    expect(isStepPart(undefined)).toBe(false);
  });

  it("activityCount counts tools + reasoning only", () => {
    expect(activityCount([P("step-start"), P("reasoning"), P("tool"), P("step-finish")])).toBe(2);
    expect(activityCount([])).toBe(0);
    expect(activityCount(undefined)).toBe(0);
  });
});

describe("stepChipLabel — explicit buckets, never total (D4)", () => {
  const finish = (tokens: unknown) => ({ id: "f", type: "step-finish", tokens });
  const start = { id: "s", type: "step-start" };

  it("lists input / output / reasoning explicitly and labels cache read/write separately (nested shape)", () => {
    expect(
      stepChipLabel(finish({ total: 949630, input: 1234, output: 340, reasoning: 56, cache: { read: 900000, write: 48000 } }), { index: 1 }),
    ).toBe("Step 1 · in 1.2k · out 340 · reasoning 56 · cache read 900k · cache write 48k");
  });

  it("NEVER reads tokens.total — the pre-grouping top-level sum read 951,260 for the same input", () => {
    const label = stepChipLabel(finish({ total: 949630, input: 1234, output: 340, reasoning: 56, cache: { read: 900000, write: 48000 } }), { index: 1 });
    for (const banned of ["951,260", "951k", "949,630", "949.6k", "1,574", "total"]) expect(label).not.toContain(banned);
    // Without `total` the label is byte-identical — total is not an input.
    const noTotal = { input: 1234, output: 340, reasoning: 56, cache: { read: 900000, write: 48000 } };
    expect(stepChipLabel(finish(noTotal), { index: 1 })).toBe(label);
  });

  it("recognises the FLAT cache_* keys too (obligation f), nested wins when both are present", () => {
    expect(stepChipLabel(finish({ input: 100, output: 20, cache_read: 5000, cache_write: 300 }), { index: 2 })).toBe(
      "Step 2 · in 100 · out 20 · cache read 5.0k · cache write 300",
    );
    expect(
      stepChipLabel(finish({ input: 100, cache_read: 5000, cache: { read: 900000, write: 0 } }), { index: 1 }),
    ).toBe("Step 1 · in 100 · cache read 900k");
  });

  it("omits zero / absent / negative buckets — never renders a 0", () => {
    expect(stepChipLabel(finish({ total: 2020, input: 900, output: 120, reasoning: 0, cache: { read: 1000, write: 0 } }), { index: 2 })).toBe(
      "Step 2 · in 900 · out 120 · cache read 1.0k",
    );
    expect(stepChipLabel(finish({ input: -5, output: 0, reasoning: -1 }), { index: 1 })).toBe("Step 1");
  });

  it("accepts numeric strings and ignores non-numeric garbage", () => {
    expect(stepChipLabel(finish({ input: "1234", output: "abc", reasoning: null }), { index: 1 })).toBe("Step 1 · in 1.2k");
  });

  it("performs NO cross-step or per-run sum — each chip reads only its own part", () => {
    const a = stepChipLabel(finish({ input: 1000, output: 2000 }), { index: 1 });
    const b = stepChipLabel(finish({ input: 3000 }), { index: 2 });
    expect(a).toBe("Step 1 · in 1.0k · out 2.0k");
    expect(b).toBe("Step 2 · in 3.0k");
  });

  it("DEGRADED INPUT fallback is explicit and the label is always non-empty (obligation f / INV-7)", () => {
    expect(stepChipLabel(finish(undefined), { index: 3 })).toBe("Step 3");
    expect(stepChipLabel(finish(null), {})).toBe("Step");
    expect(stepChipLabel(finish("lots"), { index: 1 })).toBe("Step 1");
    expect(stepChipLabel(finish([1, 2, 3]), { index: 1 })).toBe("Step 1");
    expect(stepChipLabel(finish({}), { index: 1 })).toBe("Step 1");
    expect(stepChipLabel(finish({ total: 5, input: 0, output: 0 }), {})).toBe("Step");
    expect(stepChipLabel(start, {})).toBe("Step");
    expect(stepChipLabel({}, {})).toBe("Step");
    expect(stepChipLabel(undefined, {})).toBe("Step");
    // (null context is a type violation, but the helper must never throw)
    expect(stepChipLabel(null, null as any)).toBe("Step");
    // No index (orphan) + real buckets → buckets without a number.
    expect(stepChipLabel(finish({ input: 10, output: 20 }), {})).toBe("Step · in 10 · out 20");
  });
});

describe("rowElapsedTail + elapsed wording (D5, obligation b)", () => {
  it("elapsed = info.time.created → completed in the chat's m/s vocabulary", () => {
    expect(rowElapsedTail({ time: { created: 1000, completed: 5900 } }, true)).toBe("elapsed 5s");
    expect(rowElapsedTail({ time: { created: 0, completed: 1000 } }, true)).toBe("elapsed 1s");
    expect(rowElapsedTail({ time: { created: 0, completed: 29_416_000 } }, true)).toBe("elapsed 490m 16s");
    expect(fmtElapsed(59_400)).toBe("59s");
    expect(fmtElapsed(60_000)).toBe("1m 0s");
    expect(fmtElapsed(0)).toBe("0s");
    expect(fmtElapsed(-5)).toBe("0s");
  });

  it("an in-flight row (not settled, no completion) reads running — statically, no ticking", () => {
    expect(rowElapsedTail({ time: { created: 1000 } }, false)).toBe("running");
  });

  it("a settled row WITHOUT a completion (mid-history orphan) claims nothing", () => {
    expect(rowElapsedTail({ time: { created: 1000 } }, true)).toBeNull();
    expect(rowElapsedTail({}, true)).toBeNull();
    expect(rowElapsedTail(undefined, true)).toBeNull();
  });

  it("clock skew (completed < created) claims nothing rather than a fabricated duration", () => {
    expect(rowElapsedTail({ time: { created: 5000, completed: 4000 } }, true)).toBeNull();
  });

  it("is writer-agnostic: a synthesized completion stamp reads exactly like an upstream one (H2)", () => {
    const upstream = { time: { created: 1700000000000, completed: 1700000004900 } };
    const synthesized = { time: { created: 1700000000000, completed: 1700000004900 } };
    expect(rowElapsedTail(synthesized, true)).toBe("elapsed 5s");
    expect(rowElapsedTail(synthesized, true)).toBe(rowElapsedTail(upstream, true));
  });

  it("the elapsed tail rides ONLY the row's LAST step marker, with ONE visible wording for EVERY row shape — the 'round' prefix is retired (ARG-6, operator decision D1)", () => {
    const finish = (tokens: unknown) => ({ id: "f", type: "step-finish", tokens });
    // The carrier (the row's last step marker) in a row with ONE step pair.
    expect(stepChipLabel(finish({ input: 10 }), { index: 1, elapsed: "elapsed 5s" })).toBe("Step 1 · in 10 · elapsed 5s");
    // The non-carrier markers carry no elapsed.
    expect(stepChipLabel(finish({ input: 10 }), { index: 1 })).toBe("Step 1 · in 10");
    expect(stepChipLabel({ type: "step-start" }, { index: 1 })).toBe("Step 1");
    // A row with SEVERAL step pairs reads EXACTLY the same (ARG-6): the figure
    // is the message's, so it was never a per-step duration and needs no
    // `round` prefix. StepLabelContext has no row-shape flag any more.
    expect(stepChipLabel(finish({ input: 10 }), { index: 3, elapsed: "elapsed 490m 16s" })).toBe(
      "Step 3 · in 10 · elapsed 490m 16s",
    );
    // … and a stale `round` flag from a pre-S1 caller changes nothing.
    expect(stepChipLabel(finish({ input: 10 }), { index: 3, elapsed: "elapsed 490m 16s", round: true } as any)).toBe(
      "Step 3 · in 10 · elapsed 490m 16s",
    );
    expect(stepChipLabel({ type: "step-start" }, { index: 4, elapsed: "running" })).toBe("Step 4 · running");
    // An unpaired step-start after an abort is the carrier → elapsed still shows.
    expect(stepChipLabel({ type: "step-start" }, { index: 1, elapsed: "elapsed 3s" })).toBe("Step 1 · elapsed 3s");
  });

  it("elapsedTailTitle: the tail's TOOLTIP names the scope — 'message elapsed' settled, 'message running' in flight — never the visible text (ARG-15, operator decision D1)", () => {
    expect(elapsedTailTitle("elapsed 5s")).toBe("message elapsed");
    expect(elapsedTailTitle("elapsed 490m 16s")).toBe("message elapsed");
    expect(elapsedTailTitle("running")).toBe("message running");
    // End to end, for every tail shape the row can produce: never empty and
    // never a copy of what the chip already shows.
    const tails = [
      rowElapsedTail({ time: { created: 1000, completed: 2000 } }, true),
      rowElapsedTail({ time: { created: 0, completed: 29_416_000 } }, true),
      rowElapsedTail({ time: { created: 1000 } }, false),
    ];
    expect(tails).toEqual(["elapsed 1s", "elapsed 490m 16s", "running"]);
    const titles = tails.map((t) => elapsedTailTitle(t!));
    expect(titles).toEqual(["message elapsed", "message elapsed", "message running"]);
    for (const [t, title] of tails.map((t, i) => [t!, titles[i]] as const)) {
      expect(title).not.toBe("");
      expect(title).not.toBe(t);
      expect(title.startsWith("message ")).toBe(true);
    }
  });
});

describe("fmtTok mirrors usage.ts", () => {
  it("matches the shared token formatter on the chip's range", () => {
    for (const n of [1, 56, 340, 999, 1000, 1234, 9999, 10000, 48000, 900000, 1_000_000, 1_234_567]) {
      expect(fmtTok(n)).toBe(fmtTokShared(n));
    }
  });
});
