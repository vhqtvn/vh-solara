// @vitest-environment jsdom
//
// Assistant-run grouping (design O3 — docs/ai/chat-activity-grouping.md).
//
// RED-FIRST reproduction of the operator's screenshot scenario: ONE logical
// assistant turn that OpenCode split into TWO assistant message rows (after a
// long `task` tool round-trip the model continued — Thinking + a `compress`
// tool call — in a NEW row; both rows carry the SAME message-level parentID).
// Before the grouping that rendered as TWO Assistant heads with TWO Activity
// groups and Step chips around them. The contract pinned here (mounted
// ChatView through the shared row harness):
//   - ONE Assistant head + ONE shared Activity control per run;
//   - every `.msg[data-mid]` row stays a DIRECT child of `.chat-content`
//     (no wrapper, no synthetic message — D2);
//   - the single control discloses BOTH rows' activity (one state per run);
//   - Step chips show explicit token buckets + the ROW elapsed, never a
//     top-level sum / `total` (D4/D5);
//   - the elapsed tail keeps ONE visible wording for every row shape
//     (`elapsed X` / `running`); its scope word is the tail's TOOLTIP
//     (`message elapsed` / `message running`, ARG-15) on the app's own
//     tooltip carrier (`data-tip`), the tail's native `title` present and
//     empty — mounted DOM;
//   - the disclosure key is the parentID and nothing else (collapsed stays
//     collapsed across an older-row prepend, a head removal, a revert, a
//     split / merge and a session switch — obligation d; the non-contiguous
//     blocks of ONE turn disclose together, by design);
//   - the control stays reachable when the head row is Deferred or carries no
//     activity group (obligation e);
//   - rows that must not merge render as before (D1/D7).
import "./_chatRowHarness";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { fireEvent } from "@testing-library/dom";
import { createSignal } from "solid-js";
import {
  appendMessage,
  fireIntersectFor,
  mkAssistant,
  mkReasoningPart,
  mkStepPart,
  mkTextPart,
  mkToolPart,
  mkUser,
  mountChatView,
  prependMessage,
  removeMessage,
  seedMessages,
  setupRowGlobals,
  streamPart,
  teardownRowGlobals,
} from "./_chatRowHarness";
// Imported AFTER the harness so its import-time mocks are registered first
// (the same order ChatViewHistorySplit.test.tsx uses). The harness's
// `ChatView` re-export is a dead binding under vitest's transform.
import ChatViewComp from "../../src/components/ChatView";
import { setState, state } from "../../src/sync/store";

const SID = "s1";
/** A second session for the session-switch trace (never viewed before the switch). */
const SID2 = "s2";

beforeEach(() => {
  setupRowGlobals();
});
afterEach(() => {
  // Unmount FIRST: a session switch arms ChatView's read-position ack, and a
  // mounted component must not run its effects against a torn-down global
  // (`teardownRowGlobals` removes the fetch mock) or a reset store.
  cleanup();
  teardownRowGlobals();
  for (const sid of [SID, SID2]) {
    setState("messages", sid, undefined as any);
    setState("messagesDelivered", sid, undefined as any);
    setState("messagesError", sid, undefined as any);
  }
});

const flush = () => new Promise((r) => setTimeout(r, 0));

// The upstream token shape at opencode v1.18.14: explicit buckets, a NESTED
// cache map, and a `total` that a top-level sum would double-count. The
// pre-grouping Step label summed every top-level number and read
// "951,260 tok" for TOK_1 / "3,040 tok" for TOK_2.
const TOK_1 = { total: 949630, input: 1234, output: 340, reasoning: 56, cache: { read: 900000, write: 48000 } };
const TOK_2 = { total: 2020, input: 900, output: 120, reasoning: 0, cache: { read: 1000, write: 0 } };

/** One assistant row in the split-turn shape [step-start, reasoning, tool,
 *  step-finish] — step markers carry NO time (upstream has none). */
function round(
  id: string,
  parentID: string | undefined,
  tool: string,
  tokens: Record<string, any>,
  created: number,
  completed: number,
  extraInfo: Record<string, any> = {},
): any {
  const parts: Record<string, any> = {
    [id + "s"]: mkStepPart(id + "s", "step-start"),
    [id + "r"]: mkReasoningPart(id + "r", `thinking ${id}`),
    [id + "t"]: mkToolPart(id + "t", tool, `run ${tool}`),
    [id + "f"]: mkStepPart(id + "f", "step-finish", { tokens }),
  };
  return mkAssistant(id, Object.keys(parts), parts, {
    parentID,
    time: { created, completed },
    ...extraInfo,
  });
}

/** The screenshot scenario: user u1, then assistant a1 (task) and a2
 *  (compress) sharing parentID u1. Row elapsed: a1 4900ms → "5s", a2 1000ms
 *  → "1s". */
function screenshotTranscript() {
  return {
    u1: mkUser("u1"),
    a1: round("a1", "u1", "task", TOK_1, 1000, 5900, {
      cost: 0.0121,
      tokens: { input: 1234, output: 340 },
    }),
    a2: round("a2", "u1", "compress", TOK_2, 6100, 7100, {
      cost: 0.0024,
      tokens: { input: 900, output: 120 },
    }),
  };
}

const row = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-mid="${id}"]`) as HTMLElement;
/** The message ids of the rendered rows, in transcript order. */
const mids = (container: HTMLElement) =>
  Array.from((container.querySelector(".chat-content") as HTMLElement).children)
    .filter((el) => el.classList.contains("msg"))
    .map((el) => el.getAttribute("data-mid"));
/** A compaction summary row of turn u1: a run boundary that carries the SAME
 *  parentID as the loop rows around it (realistic upstream shape). */
const summaryRow = () =>
  mkAssistant("s1", ["x1"], { x1: mkTextPart("x1", "Summary of the earlier work.") }, { parentID: "u1", summary: true });

/** Every activity group container inside `root` (module class names are
 *  hashed by the bundler — the stable hook is the data attribute). */
const groups = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-activity]"));
/** The disclosure rows wrapper of a group (`.open` is the only global class
 *  on it; the module class is matched by substring). */
const wrapOf = (group: HTMLElement) => group.querySelector('[class*="activity-rows-wrap"]') as HTMLElement;
const chip = (root: HTMLElement, kind: "step-start" | "step-finish") =>
  (root.querySelector(`[data-kind="${kind}"]`)?.textContent ?? "").trim();
/** Every Step marker of `root`, in DOM order (optionally one kind). */
const markers = (root: HTMLElement, kind?: "step-start" | "step-finish") =>
  Array.from(root.querySelectorAll<HTMLElement>(kind ? `[data-kind="${kind}"]` : '[data-kind^="step-"]'));
/** The elapsed tail of a Step marker — its OWN inline span inside the label,
 *  the only wrapped part of a chip (ARG-15, operator decision D1: the scope
 *  word is the tail's TOOLTIP, never the visible text). Structure-based,
 *  because the span deliberately carries no class: the marker's icon span
 *  holds an <svg>; its label span holds text plus at most one span. null when
 *  the marker carries no tail (a non-carrier, or a carrier whose row claims
 *  nothing). */
const tailEl = (marker: Element | null | undefined) =>
  (marker?.querySelector("span > span") as HTMLElement | null) ?? null;
/** The markers of `root` that carry a tail — "exactly one carrier" counts. */
const carriers = (root: HTMLElement) => markers(root).filter((m) => tailEl(m));

/** ARG-15 on one tail span (the STRUCTURE — jsdom has no hover): the tooltip
 *  rides the app's own tooltip carrier, `data-tip` (web/src/components/
 *  Tooltip.tsx: one delegated DOM bubble; the app avoids the native `title`),
 *  and the span's native `title` is PRESENT and EMPTY — the parent-title
 *  block that keeps the marker root's full-label tooltip from showing over
 *  the app's bubble when the tail is hovered. Whether a real browser honours
 *  the block is browser UI, asserted nowhere (ARG-15 rule 4); that the bubble
 *  really appears is the desktop e2e's job (assistant-run.spec.ts). */
function expectTailTooltip(tail: HTMLElement | null | undefined, tip: string) {
  expect(tail?.getAttribute("data-tip")).toBe(tip);
  expect(tail?.hasAttribute("title")).toBe(true);
  expect(tail?.getAttribute("title")).toBe("");
}

async function mountScenario() {
  const utils = await mountChatView(SID);
  seedMessages(SID, screenshotTranscript());
  await flush();
  return utils;
}

describe("assistant run — one Assistant block, one shared Activity (screenshot scenario)", () => {
  it("renders ONE Assistant head and ONE shared control while every row stays a direct .chat-content child", async () => {
    const { container } = await mountScenario();
    const content = container.querySelector(".chat-content") as HTMLElement;
    // D2: three rows, each a DIRECT child of .chat-content — no wrapper, no
    // synthetic/representative message.
    const direct = Array.from(content.children).filter((el) => el.classList.contains("msg"));
    expect(direct.map((el) => el.getAttribute("data-mid"))).toEqual(["u1", "a1", "a2"]);
    expect(row(container, "a1").parentElement).toBe(content);
    expect(row(container, "a2").parentElement).toBe(content);
    // Run positions are declarative on the rows.
    expect(row(container, "u1").dataset.runPos).toBe("standalone");
    expect(row(container, "a1").dataset.runPos).toBe("head");
    expect(row(container, "a2").dataset.runPos).toBe("continuation");
    // ONE Assistant head: the continuation row drops only the redundant head
    // chrome (its message, parts, and actions all remain).
    const run = container.querySelectorAll('[data-mid="a1"], [data-mid="a2"]');
    const heads = container.querySelectorAll('[data-mid="a1"] .msg-role, [data-mid="a2"] .msg-role');
    expect(heads.length).toBe(1);
    expect(heads[0].textContent).toBe("Assistant");
    expect(row(container, "a1").querySelector(".msg-head")).toBeTruthy();
    expect(row(container, "a2").querySelector(".msg-head")).toBeNull();
    // ONE shared Activity control, hosted by the head row.
    const controls = container.querySelectorAll("[data-activity-head]");
    expect(controls.length).toBe(1);
    expect(row(container, "a1").contains(controls[0])).toBe(true);
    expect(controls[0].getAttribute("aria-expanded")).toBe("true");
    // The count is activity rows (tools + reasoning) across the WHOLE run —
    // the two Step chips per row are bookkeeping markers, not activity.
    expect((controls[0].textContent ?? "").trim()).toBe("Activity4");
    // Both rows keep their own activity group; neither renders a second head.
    expect(groups(row(container, "a1")).length).toBe(1);
    expect(groups(row(container, "a2")).length).toBe(1);
    expect(groups(row(container, "a1"))[0].querySelector("[data-activity-head]")).toBeNull();
    expect(groups(row(container, "a2"))[0].querySelector("[data-activity-head]")).toBeNull();
    expect(run.length).toBe(2);
  });

  it("Step chips show explicit token buckets + the ROW elapsed — never a top-level sum or `total`", async () => {
    const { container } = await mountScenario();
    const a1 = row(container, "a1");
    const a2 = row(container, "a2");
    // Step numbering is run-wide (row 2 continues the sequence).
    expect(chip(a1, "step-start")).toBe("Step 1");
    expect(chip(a2, "step-start")).toBe("Step 2");
    // step-finish: explicit buckets >0 only, cache labelled separately, the
    // row elapsed (info.time.created -> completed) rendered ONCE per row on
    // the row's LAST step marker — visible `elapsed X`, ONE wording for every
    // row shape (ARG-6). The scope word is the tail's TOOLTIP, never the text
    // (ARG-15, operator decision D1): the tail alone is wrapped in a span
    // whose `data-tip` is `message elapsed`.
    expect(chip(a1, "step-finish")).toBe(
      "Step 1 · in 1.2k · out 340 · reasoning 56 · cache read 900k · cache write 48k · elapsed 5s",
    );
    expect(chip(a2, "step-finish")).toBe("Step 2 · in 900 · out 120 · cache read 1.0k · elapsed 1s");
    const f1 = markers(a1, "step-finish")[0];
    const f2 = markers(a2, "step-finish")[0];
    expect(tailEl(f1)?.textContent).toBe("elapsed 5s");
    expectTailTooltip(tailEl(f1), "message elapsed");
    expect(tailEl(f2)?.textContent).toBe("elapsed 1s");
    expectTailTooltip(tailEl(f2), "message elapsed");
    // Exactly ONE tail span per row, on the carrier; the row's step-start (a
    // non-carrier) has none and still renders exactly its two spans …
    expect(carriers(a1).length).toBe(1);
    expect(carriers(a2).length).toBe(1);
    expect(carriers(a1)[0]).toBe(f1);
    expect(tailEl(markers(a1, "step-start")[0])).toBeNull();
    expect(markers(a1, "step-start")[0]?.childElementCount).toBe(2);
    // … and the marker keeps its hooks: one element per kind, its own `title`
    // still the WHOLE label (INV-7).
    expect(f1?.getAttribute("data-kind")).toBe("step-finish");
    expect(f1?.childElementCount).toBe(2);
    expect(f1?.getAttribute("title")).toBe(
      "Step 1 · in 1.2k · out 340 · reasoning 56 · cache read 900k · cache write 48k · elapsed 5s",
    );
    // No Step chip carries the old summed label or the `total` bucket, and the
    // visible text never carries the scope word. (The chips are read
    // individually — the header's own "1.6k tok" basis is a different
    // vocabulary and is asserted separately below.)
    const chips = [a1, a2].flatMap((r) =>
      Array.from(r.querySelectorAll('[data-kind^="step-"]')).map((el) => (el.textContent ?? "").trim()),
    );
    expect(chips.length).toBe(4);
    for (const chipText of chips) {
      for (const banned of ["951,260", "949,630", "3,040", "2,020", "total", "tok", "message"]) {
        expect(chipText).not.toContain(banned);
      }
    }
    const allText = a1.textContent! + a2.textContent!;
    for (const banned of ["951,260", "949,630", "3,040", "2,020"]) expect(allText).not.toContain(banned);
    // The header token basis is UNTOUCHED and not unified with the chip's:
    // costLabel still reads input+output per message.
    expect((a1.querySelector(".msg-cost")?.textContent ?? "").trim()).toBe("$0.0121 · 1.6k tok");
    // The continuation row has no head chrome, hence no header metrics of
    // its own — the head row's header stays the row-1 metrics.
    expect(a2.querySelector(".msg-cost")).toBeNull();
  });

  it("the single control discloses BOTH rows' activity (one disclosure state per turn)", async () => {
    const { container } = await mountScenario();
    const control = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    const g1 = groups(row(container, "a1"))[0];
    const g2 = groups(row(container, "a2"))[0];
    expect(wrapOf(g1).classList.contains("open")).toBe(true);
    expect(wrapOf(g2).classList.contains("open")).toBe(true);

    // A real DOM click on the shared control (Solid's delegated onClick).
    fireEvent.click(control);
    await flush();
    expect(control.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(g1).classList.contains("open")).toBe(false);
    expect(wrapOf(g2).classList.contains("open")).toBe(false);
    // Still exactly one control, and the rows were not remounted.
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(1);
    expect(row(container, "a1")).toBeTruthy();

    fireEvent.click(control);
    await flush();
    expect(control.getAttribute("aria-expanded")).toBe("true");
    expect(wrapOf(g1).classList.contains("open")).toBe(true);
    expect(wrapOf(g2).classList.contains("open")).toBe(true);
  });

  it("every row keeps its own per-message actions (copy / inspect / fork) beside its round", async () => {
    const { container } = await mountScenario();
    const a1 = row(container, "a1");
    const a2 = row(container, "a2");
    for (const r of [a1, a2]) {
      expect(r.querySelectorAll("button.msg-copy").length).toBe(1);
      expect(r.querySelector('button[aria-label="Inspect"]')).toBeTruthy();
      expect(r.querySelector('button[aria-label="Fork"]')).toBeTruthy();
      // Assistant rows never carry Retry.
      expect(r.querySelector('button[aria-label="Retry"]')).toBeNull();
    }
    // The continuation row's actions are its own: inspecting a2 opens a2's
    // panel and leaves a1's alone.
    fireEvent.click(a2.querySelector('button[aria-label="Inspect"]') as HTMLButtonElement);
    await flush();
    expect(a2.querySelector(".msg-inspect")).toBeTruthy();
    expect(a1.querySelector(".msg-inspect")).toBeNull();
    // Copy-with-thinking on the continuation row copies THAT message's
    // round (right-click = with thinking; a tap is text-only, and this row
    // has no text part).
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: (t: string) => (writes.push(t), Promise.resolve()) },
      configurable: true,
      writable: true,
    });
    fireEvent.click(a2.querySelector("button.msg-copy") as HTMLButtonElement);
    await flush();
    expect(writes).toEqual([""]); // tap → text-only → no prose in this round
    fireEvent.contextMenu(a2.querySelector("button.msg-copy") as HTMLButtonElement);
    await flush();
    expect(writes.length).toBe(2);
    expect(writes[1]).toContain("thinking a2");
    expect(writes[1]).not.toContain("thinking a1");
  });
});

describe("assistant run — the disclosure key is the parentID, nothing else (obligation d)", () => {
  it("a collapsed run stays collapsed across an older-row prepend and a head removal", async () => {
    const { container } = await mountScenario();
    const control = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    fireEvent.click(control);
    await flush();
    expect(control.getAttribute("aria-expanded")).toBe("false");

    // Load-older prepend: an older user turn lands at the front. The run's
    // membership and key are unchanged → still collapsed, and the resident
    // rows were not remounted.
    const a1Before = row(container, "a1");
    const a2Before = row(container, "a2");
    prependMessage(SID, mkUser("u0"));
    await flush();
    expect(row(container, "a1")).toBe(a1Before);
    expect(row(container, "a2")).toBe(a2Before);
    expect(row(container, "a1").dataset.runPos).toBe("head");
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(1);
    expect(container.querySelector("[data-activity-head]")?.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);

    // Head removal (revert/delete of a1): a2 becomes the head and inherits
    // the SAME control with the SAME state — the key is the parentID, never
    // the run's first message id.
    removeMessage(SID, "a1");
    await flush();
    expect(row(container, "a1")).toBeNull();
    expect(row(container, "a2")).toBe(a2Before);
    expect(row(container, "a2").dataset.runPos).toBe("head");
    const after = container.querySelectorAll("[data-activity-head]");
    expect(after.length).toBe(1);
    expect(row(container, "a2").contains(after[0])).toBe(true);
    expect(after[0].getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);
    // The run is now single-row; the control moved in-flow but the state
    // survived. Expanding works from the new location.
    fireEvent.click(after[0] as HTMLButtonElement);
    await flush();
    expect(after[0].getAttribute("aria-expanded")).toBe("true");
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(true);
  });

  it("[review 1] a collapsed segment stays collapsed when an earlier same-parent segment loads above its summary barrier — and both blocks of the turn disclose together", async () => {
    // Commit-review 1 BLOCK (tier1_b.F1 / tier1_b.F2 / tier1_c.F1): the run key
    // used to be the run's visible ORDINAL among the parent's runs, so a
    // Load-older prepend of an earlier same-parent segment re-keyed the
    // unchanged resident run — it silently re-expanded, and its collapsed
    // state moved to the newly loaded run. The key is the parentID now: the
    // resident cannot be re-keyed, and the newly loaded block — the SAME turn
    // — reads the same (collapsed) state.
    //
    // Cold window: the loaded history STARTS mid-turn, at a3. The turn's user
    // row, its earlier segment and the compaction summary that split the turn
    // are not loaded yet.
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      a3: round("a3", "u1", "task", TOK_1, 1000, 5900),
      a4: round("a4", "u1", "compress", TOK_2, 6100, 7100),
    });
    await flush();
    const resident = row(container, "a3").querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(1);
    fireEvent.click(resident);
    await flush();
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a4"))[0]).classList.contains("open")).toBe(false);

    // Load older: the summary barrier, the earlier same-parent segment and the
    // turn's user row land at the front (each prepend goes to the very front).
    prependMessage(
      SID,
      mkAssistant("s1", ["x1"], { x1: mkTextPart("x1", "Summary of the earlier work.") }, { parentID: "u1", summary: true }),
    );
    prependMessage(SID, round("a1", "u1", "task", TOK_1, 100, 900));
    prependMessage(SID, mkUser("u1"));
    await flush();
    const content = container.querySelector(".chat-content") as HTMLElement;
    const mids = Array.from(content.children)
      .filter((el) => el.classList.contains("msg"))
      .map((el) => el.getAttribute("data-mid"));
    expect(mids).toEqual(["u1", "a1", "s1", "a3", "a4"]);
    expect(row(container, "a1").dataset.runPos).toBe("head");
    expect(row(container, "s1").dataset.runPos).toBe("standalone");
    expect(row(container, "a3").dataset.runPos).toBe("head");
    expect(row(container, "a4").dataset.runPos).toBe("continuation");

    // The resident segment kept its key: the SAME control element, still
    // collapsed, and both its rows stay closed.
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(2);
    expect(row(container, "a3").contains(resident)).toBe(true);
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a3"))[0]).classList.contains("open")).toBe(false);
    expect(wrapOf(groups(row(container, "a4"))[0]).classList.contains("open")).toBe(false);
    // The earlier segment renders a control of its own — and it is the SAME
    // turn, so it reads the SAME state: collapsed with the resident (fix 3:
    // one turn, one disclosure state). Each block's badge still counts only
    // its own rows.
    const earlier = row(container, "a1").querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(earlier).toBeTruthy();
    expect(earlier).not.toBe(resident);
    expect(earlier.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a1"))[0]).classList.contains("open")).toBe(false);
    expect((resident.textContent ?? "").trim()).toBe("Activity4");
    expect((earlier.textContent ?? "").trim()).toBe("Activity2");
    // One state: either control moves every block of the turn.
    fireEvent.click(earlier);
    await flush();
    expect(earlier.getAttribute("aria-expanded")).toBe("true");
    expect(resident.getAttribute("aria-expanded")).toBe("true");
    expect(wrapOf(groups(row(container, "a4"))[0]).classList.contains("open")).toBe(true);
    fireEvent.click(resident);
    await flush();
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(earlier.getAttribute("aria-expanded")).toBe("false");

    // Remove the earlier segment and its barrier: the resident — now the
    // turn's only block — is unchanged, still collapsed.
    removeMessage(SID, "a1");
    await flush();
    expect(row(container, "a1")).toBeNull();
    expect(row(container, "a3").contains(resident)).toBe(true);
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    removeMessage(SID, "s1");
    await flush();
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(1);
    expect(row(container, "a3").contains(resident)).toBe(true);
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a4"))[0]).classList.contains("open")).toBe(false);
  });

  it("[review 2] a removed head row that returns ABOVE a summary barrier rejoins the turn's ONE disclosure state — the run that stayed never re-expands", async () => {
    // Commit-review 2 BLOCK (tier1_c.F1 / tier1_c.F2): both rows of a run
    // remembered the run's key. Revert the head row and the tail keeps the
    // key (collapsed). When the head then came back behind a NEW compaction
    // summary it still remembered that key — and claimed it first, so the
    // resident, collapsed run was re-keyed and silently re-expanded while
    // its state moved to the returning row. The key is the parentID now.
    const { container } = await mountChatView(SID);
    seedMessages(SID, screenshotTranscript());
    await flush();
    const hoisted = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    fireEvent.click(hoisted);
    await flush();
    expect(hoisted.getAttribute("aria-expanded")).toBe("false");

    // The head row is reverted: a2 is now the whole run, with the in-flow
    // control in its own row, still collapsed.
    removeMessage(SID, "a1");
    await flush();
    const residentRow = row(container, "a2");
    const resident = residentRow.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(1);
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(residentRow)[0]).classList.contains("open")).toBe(false);

    // a1 comes back ABOVE a compaction summary (the turn was compacted in
    // between). The transcript reads [u1, a1, s1, a2]; only the resident run's
    // rows were never touched.
    removeMessage(SID, "u1");
    prependMessage(
      SID,
      mkAssistant("s1", ["x1"], { x1: mkTextPart("x1", "Summary of the earlier work.") }, { parentID: "u1", summary: true }),
    );
    prependMessage(SID, round("a1", "u1", "task", TOK_1, 1000, 5900));
    prependMessage(SID, mkUser("u1"));
    await flush();
    const content = container.querySelector(".chat-content") as HTMLElement;
    const mids = Array.from(content.children)
      .filter((el) => el.classList.contains("msg"))
      .map((el) => el.getAttribute("data-mid"));
    expect(mids).toEqual(["u1", "a1", "s1", "a2"]);
    expect(row(container, "a1").dataset.runPos).toBe("head");
    expect(row(container, "s1").dataset.runPos).toBe("standalone");
    expect(row(container, "a2").dataset.runPos).toBe("head");

    // The resident run kept its key: the SAME row, the SAME control, still
    // collapsed — the returning row took nothing from it.
    expect(row(container, "a2")).toBe(residentRow);
    expect(residentRow.contains(resident)).toBe(true);
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(residentRow)[0]).classList.contains("open")).toBe(false);
    // The returning row has a control of its own and is the SAME turn: it
    // reads the same collapsed state (fix 3: one turn, one disclosure state).
    const returning = row(container, "a1").querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(2);
    expect(returning).toBeTruthy();
    expect(returning).not.toBe(resident);
    expect(returning.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a1"))[0]).classList.contains("open")).toBe(false);
    // One state: either control moves both blocks.
    fireEvent.click(returning);
    await flush();
    expect(returning.getAttribute("aria-expanded")).toBe("true");
    expect(resident.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(resident);
    await flush();
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(returning.getAttribute("aria-expanded")).toBe("false");
  });

  it("[review 3] a returning row that joins ANOTHER resident block above a barrier never re-expands the collapsed block — [a1,a2] → [a2] → [b,s1,a2] → [a1,b,s1,a2]", async () => {
    // Commit-review 3 BLOCK (tier1_b.F1 / tier1_b.F2) — the third re-key trace
    // of one class, which is what retired the membership-derived key designs
    // (a visible ordinal, then a minted-then-carried number). The carried-key
    // design resolved blocks that still held a resident row first, but still
    // accepted a RETURNING member's remembered key before a RESIDENT member's:
    // in the last pass the block {a1,b} took a1's old key and the collapsed,
    // unchanged block {a2} was minted another one — it silently re-expanded.
    // The key is the parentID now: nothing in this sequence can change it.
    const { container } = await mountChatView(SID);
    seedMessages(SID, screenshotTranscript());
    await flush();
    const hoisted = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    fireEvent.click(hoisted);
    await flush();
    expect(hoisted.getAttribute("aria-expanded")).toBe("false");

    // The head row is reverted: a2 is the whole turn, still collapsed.
    removeMessage(SID, "a1");
    await flush();
    expect(mids(container)).toEqual(["u1", "a2"]);
    const residentRow = row(container, "a2");
    const resident = residentRow.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(resident.getAttribute("aria-expanded")).toBe("false");

    // [u1, b, s1, a2]: a compaction summary and a NEW row of the same turn
    // land above a2 (each prepend goes to the very front).
    removeMessage(SID, "u1");
    prependMessage(SID, summaryRow());
    prependMessage(SID, round("b", "u1", "task", TOK_1, 200, 900));
    prependMessage(SID, mkUser("u1"));
    await flush();
    expect(mids(container)).toEqual(["u1", "b", "s1", "a2"]);
    expect(row(container, "a2")).toBe(residentRow);
    expect(residentRow.contains(resident)).toBe(true);
    expect(resident.getAttribute("aria-expanded")).toBe("false");

    // [u1, a1, b, s1, a2]: the reverted head returns — on top of b, so it
    // joins the OTHER resident block, not the one that stayed.
    removeMessage(SID, "u1");
    prependMessage(SID, round("a1", "u1", "task", TOK_2, 100, 200));
    prependMessage(SID, mkUser("u1"));
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "b", "s1", "a2"]);
    expect(row(container, "a1").dataset.runPos).toBe("head");
    expect(row(container, "b").dataset.runPos).toBe("continuation");
    expect(row(container, "s1").dataset.runPos).toBe("standalone");
    expect(row(container, "a2").dataset.runPos).toBe("head");

    // The block that stayed: the SAME row, the SAME control, STILL collapsed.
    expect(row(container, "a2")).toBe(residentRow);
    expect(residentRow.contains(resident)).toBe(true);
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(residentRow)[0]).classList.contains("open")).toBe(false);
    // The other block: its own (hoisted) control, reading the same state —
    // the turn has ONE disclosure state; no block took it off as "its own".
    const controls = container.querySelectorAll("[data-activity-head]");
    expect(controls.length).toBe(2);
    const other = row(container, "a1").querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(other).toBe(controls[0]);
    expect(other).not.toBe(resident);
    expect(other.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "b"))[0]).classList.contains("open")).toBe(false);
    // One state: either control moves both blocks — toggling from the block
    // that joined later moves the one that stayed, not just itself.
    fireEvent.click(other);
    await flush();
    expect(other.getAttribute("aria-expanded")).toBe("true");
    expect(resident.getAttribute("aria-expanded")).toBe("true");
    expect(wrapOf(groups(residentRow)[0]).classList.contains("open")).toBe(true);
    fireEvent.click(resident);
    await flush();
    expect(resident.getAttribute("aria-expanded")).toBe("false");
    expect(other.getAttribute("aria-expanded")).toBe("false");
  });

  it("[trace iv] a removed head row that returns WITHOUT a barrier is the same run again — still collapsed", async () => {
    // The baseline of the series: no barrier, no second block. The run loses
    // its head and gets it back (revert → unrevert).
    const { container } = await mountChatView(SID);
    seedMessages(SID, screenshotTranscript());
    await flush();
    fireEvent.click(container.querySelector("[data-activity-head]") as HTMLButtonElement);
    await flush();
    removeMessage(SID, "a1");
    await flush();
    const residentRow = row(container, "a2");
    const resident = residentRow.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(mids(container)).toEqual(["u1", "a2"]);
    expect(resident.getAttribute("aria-expanded")).toBe("false");

    removeMessage(SID, "u1");
    prependMessage(SID, round("a1", "u1", "task", TOK_1, 1000, 5900));
    prependMessage(SID, mkUser("u1"));
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    expect(row(container, "a2")).toBe(residentRow);
    expect(row(container, "a2").dataset.runPos).toBe("continuation");
    // One multi-row run again: ONE control, hoisted into the head row, and
    // still collapsed.
    const controls = container.querySelectorAll("[data-activity-head]");
    expect(controls.length).toBe(1);
    expect(row(container, "a1").contains(controls[0])).toBe(true);
    expect(controls[0].getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(residentRow)[0]).classList.contains("open")).toBe(false);
    fireEvent.click(controls[0] as HTMLButtonElement);
    await flush();
    expect(controls[0].getAttribute("aria-expanded")).toBe("true");
    expect(wrapOf(groups(residentRow)[0]).classList.contains("open")).toBe(true);
  });

  it("one turn, one state: a barrier splitting the run leaves BOTH blocks collapsed and removing it re-fuses them — the state never changes", async () => {
    const { container } = await mountChatView(SID);
    const byId = screenshotTranscript();
    seedMessages(SID, byId);
    await flush();
    fireEvent.click(container.querySelector("[data-activity-head]") as HTMLButtonElement);
    await flush();
    // The store mutates `byId` in place (removeMessage deletes from it), so
    // the rows that leave and come back are captured up front.
    const { u1, a2 } = byId;

    // Split: a compaction summary lands between the two rows → [u1, a1, s1, a2].
    removeMessage(SID, "u1");
    removeMessage(SID, "a2");
    appendMessage(SID, summaryRow());
    appendMessage(SID, a2); // the SAME row object returns (un-revert)
    prependMessage(SID, u1);
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "s1", "a2"]);
    expect(row(container, "a1").dataset.runPos).toBe("head");
    expect(row(container, "a2").dataset.runPos).toBe("head");
    // Each block renders its own control — and both read the one state.
    const controls = container.querySelectorAll("[data-activity-head]");
    expect(controls.length).toBe(2);
    expect(controls[0].getAttribute("aria-expanded")).toBe("false");
    expect(controls[1].getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a1"))[0]).classList.contains("open")).toBe(false);
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);

    // Merge: the barrier goes → one run again, one hoisted control, still
    // collapsed.
    removeMessage(SID, "s1");
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    const merged = container.querySelectorAll("[data-activity-head]");
    expect(merged.length).toBe(1);
    expect(row(container, "a1").contains(merged[0])).toBe(true);
    expect(merged[0].getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);
  });

  it("a collapsed turn stays collapsed across a session switch — through the cold-open hold of the next session and back", async () => {
    // Review 3 DEFER (tier1_d.F1): every mounted test used ONE session, so
    // "stays collapsed across a session switch" was an untested claim — and
    // during the cold-open hold (ChatView keeps the previous transcript
    // mounted while the entering session is still cold) that transcript read
    // the ENTERING session's state namespace, so a collapsed turn re-expanded
    // for the length of the hold. The namespace follows the session that
    // OWNS the rendered list now.
    const [sid, setSid] = createSignal(SID);
    const { container } = render(() => <ChatViewComp sessionId={sid()} />);
    await waitFor(() => expect((state as any).messages[SID]).toBeTruthy());
    seedMessages(SID, screenshotTranscript());
    await flush();
    const control = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    fireEvent.click(control);
    await flush();
    expect(control.getAttribute("aria-expanded")).toBe("false");

    // Switch to a NEVER-VIEWED session: its slot is reserved cold (empty,
    // not delivered), so ChatView holds the previous transcript on screen.
    setSid(SID2);
    await flush();
    expect((state as any).messages[SID2]).toEqual({ order: [], byId: {} });
    expect((state as any).messagesDelivered[SID2]).toBe(false);
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    // The held transcript keeps reading ITS OWN session's state: collapsed.
    const held = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(held.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);

    // The entering session delivers a transcript of its own (a different
    // turn): it renders at the default — expanded. s1's state is untouched.
    seedMessages(SID2, {
      v1: mkUser("v1"),
      b1: round("b1", "v1", "task", TOK_1, 1000, 5900),
      b2: round("b2", "v1", "compress", TOK_2, 6100, 7100),
    });
    await flush();
    expect(mids(container)).toEqual(["v1", "b1", "b2"]);
    const other = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(other.getAttribute("aria-expanded")).toBe("true");

    // Back to the first session (its cached transcript is kept): the turn is
    // STILL collapsed.
    setSid(SID);
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    const back = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(back.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a1"))[0]).classList.contains("open")).toBe(false);
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);
  });

  it("appending a continuation row mid-stream keeps the run's collapsed state", async () => {
    const { container } = await mountChatView(SID);
    // Only a1 is resident so far — a single-row run with an in-flow control.
    seedMessages(SID, { u1: mkUser("u1"), a1: round("a1", "u1", "task", TOK_1, 1000, 5900) });
    await flush();
    let control = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(container.querySelector('[data-mid="a1"] .msg-role')?.textContent).toBe("Assistant");
    fireEvent.click(control);
    await flush();
    expect(control.getAttribute("aria-expanded")).toBe("false");

    // The continuation row arrives IN PLACE (the production append shape):
    // the run becomes multi-row, the control is hoisted to the head row, and
    // the collapsed state carries over.
    appendMessage(SID, round("a2", "u1", "compress", TOK_2, 6100, 7100));
    await flush();
    control = container.querySelector("[data-activity-head]") as HTMLButtonElement;
    expect(container.querySelectorAll("[data-activity-head]").length).toBe(1);
    expect(row(container, "a1").contains(control)).toBe(true);
    expect(control.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);
  });
});

describe("assistant run — the single control stays reachable (obligation e)", () => {
  it("hosts the control on the head row when ONLY the continuation row has an activity group", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      // head row: prose only — no activity group of its own
      a1: mkAssistant("a1", ["x1"], { x1: mkTextPart("x1", "Working on it.") }, { parentID: "u1" }),
      a2: round("a2", "u1", "compress", TOK_2, 6100, 7100),
    });
    await flush();
    const controls = container.querySelectorAll("[data-activity-head]");
    expect(controls.length).toBe(1);
    expect(row(container, "a1").contains(controls[0])).toBe(true);
    expect((controls[0].textContent ?? "").trim()).toBe("Activity2");
    fireEvent.click(controls[0] as HTMLButtonElement);
    await flush();
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);
    // The head row's prose is not activity — it stays visible.
    expect(row(container, "a1").textContent).toContain("Working on it.");
  });

  it("renders the control OUTSIDE the head row's Deferred body, so it is reachable before that row mounts", async () => {
    const { container } = await mountChatView(SID);
    // Park the run older than the eager tail (EAGER_TAIL = 30): both run rows
    // start Deferred (their .msg-parts bodies are not mounted).
    const byId: Record<string, any> = {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "task", TOK_1, 1000, 5900),
      a2: round("a2", "u1", "compress", TOK_2, 6100, 7100),
    };
    for (let i = 0; i < 31; i++) byId[`pad${i}`] = mkUser(`pad${i}`);
    seedMessages(SID, byId);
    await flush();
    const a1 = row(container, "a1");
    const a2 = row(container, "a2");
    const parts1 = a1.querySelector(".msg-parts") as HTMLElement;
    expect(parts1.children.length).toBe(0); // Deferred: body not mounted
    // The control lives in the row chrome (outside Deferred) — reachable.
    const controls = container.querySelectorAll("[data-activity-head]");
    expect(controls.length).toBe(1);
    expect(a1.contains(controls[0])).toBe(true);
    expect(parts1.contains(controls[0])).toBe(false);
    fireEvent.click(controls[0] as HTMLButtonElement);
    await flush();
    expect(controls[0].getAttribute("aria-expanded")).toBe("false");
    // When the continuation row's body later mounts (scrolled near), its
    // group renders under the run's CURRENT state — collapsed.
    const parts2 = a2.querySelector(".msg-parts") as HTMLElement;
    expect(parts2.children.length).toBe(0);
    fireIntersectFor(parts2);
    await flush();
    const g2 = groups(a2);
    expect(g2.length).toBe(1);
    expect(wrapOf(g2[0]).classList.contains("open")).toBe(false);
    expect(g2[0].querySelector("[data-activity-head]")).toBeNull();
    // …and the head row's body mounts collapsed too.
    fireIntersectFor(parts1);
    await flush();
    expect(wrapOf(groups(a1)[0]).classList.contains("open")).toBe(false);
  });
});

describe("assistant run — ONE row with several activity stretches (Q-A pin)", () => {
  it("keeps ONE control for the whole row: every stretch discloses together and the prose between them stays in place", async () => {
    // A single assistant row whose parts hold TWO activity stretches with prose
    // between them (tool → text → tool). The row is one run, so it holds ONE
    // disclosure state (D2 / H3): the control sits on the row's FIRST stretch
    // and every later stretch is headless under it. Commit-review 1 asked for
    // this shape to be pinned before it is described as intended.
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant(
        "a1",
        ["s", "t1", "x", "t2", "f"],
        {
          s: mkStepPart("s", "step-start"),
          t1: mkToolPart("t1", "bash", "ls"),
          x: mkTextPart("x", "Interim prose between the two tools."),
          t2: mkToolPart("t2", "read", "notes.md"),
          f: mkStepPart("f", "step-finish", { tokens: TOK_2 }),
        },
        { parentID: "u1" },
      ),
    });
    await flush();
    const r = row(container, "a1");
    expect(r.dataset.runPos).toBe("head");
    const controls = r.querySelectorAll("[data-activity-head]");
    expect(controls.length).toBe(1);
    const control = controls[0] as HTMLButtonElement;
    const gs = groups(r);
    expect(gs.length).toBe(2);
    // The one control sits on the FIRST stretch; the later stretch is headless.
    expect(gs[0].contains(control)).toBe(true);
    expect(gs[1].querySelector("[data-activity-head]")).toBeNull();
    // The badge counts the WHOLE row's activity (tools + reasoning), not only
    // the stretch that hosts the control.
    expect((control.textContent ?? "").trim()).toBe("Activity2");
    // Chronology is untouched (D3): stretch 1 → prose → stretch 2.
    const prose = Array.from(r.querySelectorAll("*")).find(
      (el) => el.children.length === 0 && (el.textContent ?? "").includes("Interim prose"),
    ) as HTMLElement;
    expect(prose).toBeTruthy();
    expect(gs[0].compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(prose.compareDocumentPosition(gs[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wrapOf(gs[0]).classList.contains("open")).toBe(true);
    expect(wrapOf(gs[1]).classList.contains("open")).toBe(true);

    // ONE state: the single control closes BOTH stretches …
    fireEvent.click(control);
    await flush();
    expect(control.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(r)[0]).classList.contains("open")).toBe(false);
    expect(wrapOf(groups(r)[1]).classList.contains("open")).toBe(false);
    // … while the prose between them (not activity) stays visible and in place.
    expect(prose.isConnected).toBe(true);
    expect(r.contains(prose)).toBe(true);
    expect(prose.compareDocumentPosition(groups(r)[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // … and opens both again. Still exactly one control for the row.
    fireEvent.click(control);
    await flush();
    expect(control.getAttribute("aria-expanded")).toBe("true");
    expect(wrapOf(groups(r)[0]).classList.contains("open")).toBe(true);
    expect(wrapOf(groups(r)[1]).classList.contains("open")).toBe(true);
    expect(r.querySelectorAll("[data-activity-head]").length).toBe(1);
  });
});

describe("assistant run — rows that must NOT merge render as before (D1 / D7)", () => {
  // `shared`: both assistants answer the SAME user row (the same parentID on
  // both sides of the barrier) — they are one turn, so their SEPARATE controls
  // read ONE disclosure state. A different turn, or a legacy row without
  // parentID, is independent.
  type Case = { name: string; rows: Record<string, any>; assistants: string[]; shared: boolean };
  const both = (a1Info: Record<string, any>, a2Info: Record<string, any>, between?: any, shared = true): Case => {
    const rows: Record<string, any> = {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "task", TOK_1, 1000, 5900, a1Info),
    };
    let order = 1;
    if (between) rows["mid" + order++] = between;
    rows.a2 = round("a2", "u1", "compress", TOK_2, 6100, 7100, a2Info);
    return { name: "", rows, assistants: ["a1", "a2"], shared };
  };
  const cases: Case[] = [
    { ...both({}, {}, mkUser("u2")), name: "a user row between (queued input)" },
    { ...both({}, { parentID: "other" }, undefined, false), name: "a parentID change" },
    { ...both({ error: { name: "AbortError", data: { message: "aborted" } } }, {}), name: "an info.error row" },
    {
      ...both({ error: { name: "VHSolaraNeverStartedError", data: { message: "never started" } } }, {}),
      name: "a never-started row",
    },
    {
      // H1-ADV-1: a compaction summary row carries the SAME parentID but is
      // a run boundary — it never fuses with the following loop row.
      ...both({ summary: true, agent: "compaction", mode: "compaction" }, {}),
      name: "a compaction summary row (info.summary === true) with the same parentID",
    },
    {
      // The summary row FOLLOWED by a loop row with the same parentID.
      rows: (() => {
        const rows = {
          u1: mkUser("u1"),
          s1: round("s1", "u1", "task", TOK_1, 1000, 5900, { summary: true, agent: "compaction" }),
          a2: round("a2", "u1", "compress", TOK_2, 6100, 7100),
        };
        return rows;
      })(),
      assistants: ["s1", "a2"],
      shared: true,
      name: "a loop row following a compaction summary row",
    },
    {
      // Legacy rows without parentID are standalone — and independent.
      rows: {
        u1: mkUser("u1"),
        a1: round("a1", undefined, "task", TOK_1, 1000, 5900),
        a2: round("a2", undefined, "compress", TOK_2, 6100, 7100),
      },
      assistants: ["a1", "a2"],
      shared: false,
      name: "rows without parentID (legacy)",
    },
  ];

  it.each(cases)("$name → separate Assistant heads + separate controls", async (c) => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, c.rows);
    await flush();
    for (const id of c.assistants) {
      const r = row(container, id);
      expect(r, `${id} must render its own head`).toBeTruthy();
      expect(r.querySelector(".msg-head"), `${id} must keep its head chrome`).toBeTruthy();
      expect(r.querySelector(".msg-role")?.textContent, `${id} role label`).toBe("Assistant");
      expect(r.dataset.runPos, `${id} run position`).not.toBe("continuation");
      // Each row's control lives in its own row (never shared).
      const own = r.querySelectorAll("[data-activity-head]");
      expect(own.length, `${id} owns one control`).toBe(1);
      expect(r.querySelector(".msg-copy"), `${id} keeps its copy action`).toBeTruthy();
    }
    // The controls are SEPARATE (one per block), but the state is per TURN:
    // blocks answering the same user row (the same parentID on both sides of
    // the barrier) disclose together — fix 3: one turn, one disclosure state.
    // A different turn, or a legacy row without parentID, is independent.
    const [first, second] = c.assistants.map((id) =>
      row(container, id).querySelector("[data-activity-head]") as HTMLButtonElement,
    );
    fireEvent.click(first);
    await flush();
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe(c.shared ? "false" : "true");
  });
});

// P2-WEB-059 — the follow-up pins of the landed grouping (2add3e3): the test
// gaps its commit reviews named. Numbered by the backlog item they close.
describe("assistant run — follow-up pins (P2-WEB-059)", () => {
  /** Every Step chip of a row, in DOM order (start and finish markers). */
  const chips = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-kind^="step-"]')).map((el) => (el.textContent ?? "").trim());
  const controlOf = (root: HTMLElement) =>
    (root.querySelector("[data-activity-head]") as HTMLButtonElement) ?? null;
  /** One assistant row holding `n` step pairs — [step-start, reasoning, tool,
   *  step-finish] × n, the several-rounds shape. `trailingStart` adds an
   *  in-flight, unpaired step-start at the end. */
  function rounds(id: string, n: number, info: Record<string, any> = {}, trailingStart = false) {
    const parts: Record<string, any> = {};
    for (let k = 1; k <= n; k++) {
      parts[`${id}s${k}`] = mkStepPart(`${id}s${k}`, "step-start");
      parts[`${id}r${k}`] = mkReasoningPart(`${id}r${k}`, `thinking ${k}`);
      parts[`${id}t${k}`] = mkToolPart(`${id}t${k}`, "task", `run ${k}`);
      parts[`${id}f${k}`] = mkStepPart(`${id}f${k}`, "step-finish", { tokens: { input: 100 * k, output: 10 } });
    }
    if (trailingStart) parts[`${id}s${n + 1}`] = mkStepPart(`${id}s${n + 1}`, "step-start");
    return mkAssistant(id, Object.keys(parts), parts, { parentID: "u1", ...info });
  }

  it("[2] a REPEATED step-finish is NUMBERLESS through the real label wiring — the bare 'Step', its buckets and the row elapsed kept", async () => {
    // Degraded input only: [step-start, tool, step-finish, step-finish].
    // indexSteps clears its open step when the first finish consumes it, so
    // the second has no number to repeat and MessageParts.stepLabelFor hands
    // the label an unknown index. It is still the row's LAST marker, so it
    // stays the elapsed carrier (mkAssistant time 1_000 → 2_000 = 1s).
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant(
        "a1",
        ["s", "t", "f", "f2"],
        {
          s: mkStepPart("s", "step-start"),
          t: mkToolPart("t", "bash", "ls"),
          f: mkStepPart("f", "step-finish", { tokens: TOK_2 }),
          f2: mkStepPart("f2", "step-finish", { tokens: { input: 7, output: 3 } }),
        },
        { parentID: "u1" },
      ),
      u2: mkUser("u2"),
    });
    await flush();
    expect(chips(row(container, "a1"))).toEqual([
      "Step 1",
      "Step 1 · in 900 · out 120 · cache read 1.0k",
      "Step · in 7 · out 3 · elapsed 1s",
    ]);
  });

  it("[3] collapse → expand → collapse round-trips through the one state writer; expanded is the DEFAULT again each time", async () => {
    // assistantRun.toggleRunOpen removes the entry on expand (never stores
    // `true`). Mounted: every step of the round trip reads correctly on BOTH
    // rows of the turn, and the control element is never re-created.
    const { container } = await mountScenario();
    const control = controlOf(container);
    expect(control).not.toBeNull();
    for (const step of [false, true, false, true, false]) {
      fireEvent.click(control as HTMLButtonElement);
      await flush();
      expect(controlOf(container)).toBe(control);
      expect(control?.getAttribute("aria-expanded")).toBe(String(step));
      expect(wrapOf(groups(row(container, "a1"))[0]).classList.contains("open")).toBe(step);
      expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(step);
    }
  });

  it("[4a] toggling a HELD row during a cold session switch writes to the LIST OWNER's namespace — never to the entering session's", async () => {
    // Review 4 (tier1_d.F1): the READ direction of the hold was pinned (the
    // held transcript keeps reading its own session's state), the WRITE
    // direction was not. The entering session here carries the SAME
    // disclosure key (`p:u1`) on purpose, so ONLY the session prefix of the
    // state key tells the two turns apart: a toggle written under
    // props.sessionId would collapse a turn of a session nobody touched.
    const [sid, setSid] = createSignal(SID);
    const { container } = render(() => <ChatViewComp sessionId={sid()} />);
    await waitFor(() => expect((state as any).messages[SID]).toBeTruthy());
    seedMessages(SID, screenshotTranscript());
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);

    // Cold switch: s2 is never viewed → its slot is reserved cold (not
    // delivered) and s1's transcript is HELD on screen, still expanded.
    setSid(SID2);
    await flush();
    expect((state as any).messagesDelivered[SID2]).toBe(false);
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    const held = controlOf(container);
    expect(held?.getAttribute("aria-expanded")).toBe("true");

    // Toggle the HELD turn while s2 is the props session.
    fireEvent.click(held as HTMLButtonElement);
    await flush();
    expect(held?.getAttribute("aria-expanded")).toBe("false");

    // s2 delivers a transcript that carries the SAME key. It renders at its
    // default — expanded: the hold toggle never landed in s2's namespace.
    seedMessages(SID2, {
      u1: mkUser("u1"),
      b1: round("b1", "u1", "task", TOK_1, 1000, 5900),
      b2: round("b2", "u1", "compress", TOK_2, 6100, 7100),
    });
    await flush();
    expect(mids(container)).toEqual(["u1", "b1", "b2"]);
    const other = controlOf(container);
    expect(other).not.toBe(held);
    expect(other?.getAttribute("aria-expanded")).toBe("true");
    expect(wrapOf(groups(row(container, "b1"))[0]).classList.contains("open")).toBe(true);
    expect(wrapOf(groups(row(container, "b2"))[0]).classList.contains("open")).toBe(true);

    // Back on s1: the toggle landed where the held rows READ — still collapsed.
    setSid(SID);
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    const back = controlOf(container);
    expect(back?.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a1"))[0]).classList.contains("open")).toBe(false);
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);
  });

  it("[4b] evict + re-add: the rows leave the DOM and the turn comes back as NEW objects — still collapsed", async () => {
    // Review 4 (tier1_d.F2): the pure suite pins evict + rehydrate against a
    // key model; this is the mounted proof. The state is keyed by the session
    // plus the parentID, so it cannot depend on row identity.
    const { container } = await mountScenario();
    const control = controlOf(container);
    fireEvent.click(control as HTMLButtonElement);
    await flush();
    expect(control?.getAttribute("aria-expanded")).toBe("false");
    const a1Before = row(container, "a1");
    const a2Before = row(container, "a2");

    // Evict: the session's list is delivered-and-empty — every row unmounts.
    setState("messages", SID, { order: [], byId: {} });
    await flush();
    expect(mids(container)).toEqual([]);
    expect(container.querySelector("[data-activity-head]")).toBeNull();

    // Re-add: the same transcript returns as fresh message objects.
    seedMessages(SID, screenshotTranscript());
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    expect(row(container, "a1")).not.toBe(a1Before);
    expect(row(container, "a2")).not.toBe(a2Before);
    const back = controlOf(container);
    expect(back).not.toBe(control);
    expect(row(container, "a1").contains(back as HTMLButtonElement)).toBe(true);
    expect(back?.getAttribute("aria-expanded")).toBe("false");
    expect(wrapOf(groups(row(container, "a1"))[0]).classList.contains("open")).toBe(false);
    expect(wrapOf(groups(row(container, "a2"))[0]).classList.contains("open")).toBe(false);
  });

  it("[4c] each block of a split turn restarts its Step numbering at 1 — numbering and badges are per block, the disclosure state is per turn", async () => {
    // Review 4 (tier1_d.F3): the doc states it ("What stays per block");
    // nothing asserted it. One turn, two blocks: [a1] | summary | [a3, a4].
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "task", TOK_1, 1000, 5900),
      s1: summaryRow(),
      a3: round("a3", "u1", "task", TOK_1, 1000, 5900),
      a4: round("a4", "u1", "compress", TOK_2, 6100, 7100),
    });
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "s1", "a3", "a4"]);
    expect(row(container, "a1").dataset.runPos).toBe("head");
    expect(row(container, "a3").dataset.runPos).toBe("head");
    expect(row(container, "a4").dataset.runPos).toBe("continuation");
    // Block 1 numbers from 1 …
    expect(chips(row(container, "a1"))).toEqual([
      "Step 1",
      "Step 1 · in 1.2k · out 340 · reasoning 56 · cache read 900k · cache write 48k · elapsed 5s",
    ]);
    // … and so does block 2: the barrier RESETS the base, then the block
    // continues (a4 is the block's second step, not the turn's third).
    expect(chips(row(container, "a3"))).toEqual([
      "Step 1",
      "Step 1 · in 1.2k · out 340 · reasoning 56 · cache read 900k · cache write 48k · elapsed 5s",
    ]);
    expect(chip(row(container, "a4"), "step-start")).toBe("Step 2");
    expect(chip(row(container, "a4"), "step-finish")).toMatch(/^Step 2 · /);
    // Badges are per block as well: [a1] counts 2, [a3, a4] counts 4.
    const badge = (id: string) =>
      (row(container, id).querySelector("[data-activity-head]")?.textContent ?? "").trim();
    expect(badge("a1")).toBe("Activity2");
    expect(badge("a3")).toBe("Activity4");
    // … while ONE toggle still collapses every block of the turn.
    fireEvent.click(row(container, "a1").querySelector("[data-activity-head]") as HTMLButtonElement);
    await flush();
    for (const id of ["a1", "a3", "a4"]) {
      expect(wrapOf(groups(row(container, id))[0]).classList.contains("open")).toBe(false);
    }
  });

  it("[5] elapsed wiring of a row with SEVERAL step pairs: steps numbered 1..n, buckets per step, the ROW elapsed ONCE — on the LAST marker, visible 'elapsed' like any other row ('round' retired), tooltip 'message elapsed'", async () => {
    // A single-row run (the control is in-flow), three rounds in one row.
    // 1_000 → 29_417_000 ms = 29_416_000 ms = 490m 16s.
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: rounds("a1", 3, { time: { created: 1_000, completed: 29_417_000 } }),
      u2: mkUser("u2"),
    });
    await flush();
    const a1 = row(container, "a1");
    expect(chips(a1)).toEqual([
      "Step 1",
      "Step 1 · in 100 · out 10",
      "Step 2",
      "Step 2 · in 200 · out 10",
      "Step 3",
      "Step 3 · in 300 · out 10 · elapsed 490m 16s",
    ]);
    // Exactly one chip carries an elapsed, and it is the row's LAST marker …
    const all = chips(a1);
    const withElapsed = all.filter((c) => c.includes("elapsed"));
    expect(withElapsed).toEqual(["Step 3 · in 300 · out 10 · elapsed 490m 16s"]);
    expect(all[all.length - 1]).toBe(withElapsed[0]);
    // … and it is the ONLY marker with a tail span: the row's several step
    // pairs get no wording of their own (no `round` — ARG-6, operator decision
    // D1) and the scope word rides the tooltip alone (ARG-15).
    expect(all.filter((c) => c.includes("round"))).toEqual([]);
    const cs = carriers(a1);
    expect(cs.length).toBe(1);
    expect(cs[0]).toBe(markers(a1)[markers(a1).length - 1]);
    expect(cs[0]?.getAttribute("data-kind")).toBe("step-finish");
    expect(tailEl(cs[0])?.textContent).toBe("elapsed 490m 16s");
    expectTailTooltip(tailEl(cs[0]), "message elapsed");
    expect(cs[0]?.getAttribute("title")).toBe("Step 3 · in 300 · out 10 · elapsed 490m 16s");
    // The badge counts activity rows only (3 reasoning + 3 tools); step
    // markers are bookkeeping.
    const control = a1.querySelector("[data-activity-head]");
    expect(control).toBeTruthy();
    expect((control?.textContent ?? "").trim()).toBe("Activity6");
  });

  it("[5] the same row IN FLIGHT (not settled, trailing unpaired start): no elapsed on the closed steps, visible 'running' with the 'message running' tooltip on the open one", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, { u1: mkUser("u1"), a1: rounds("a1", 3, { time: { created: 5_000 } }, true) });
    await flush();
    expect(chips(row(container, "a1"))).toEqual([
      "Step 1",
      "Step 1 · in 100 · out 10",
      "Step 2",
      "Step 2 · in 200 · out 10",
      "Step 3",
      "Step 3 · in 300 · out 10",
      "Step 4 · running",
    ]);
    // The carrier is the trailing UNPAIRED step-start — a step-start carries
    // the tail too, not only a step-finish — and its tooltip alone says the
    // row is running (ARG-15).
    const cs = carriers(row(container, "a1"));
    expect(cs.length).toBe(1);
    expect(cs[0]?.getAttribute("data-kind")).toBe("step-start");
    expect(tailEl(cs[0])?.textContent).toBe("running");
    expectTailTooltip(tailEl(cs[0]), "message running");
    expect(cs[0]?.getAttribute("title")).toBe("Step 4 · running");
  });

  it("[5] the tail follows its label: when the in-flight row settles, the SAME marker reads 'elapsed X' with the 'message elapsed' tooltip — no remount, never a stale 'running'", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, { u1: mkUser("u1"), a1: rounds("a1", 1, { time: { created: 5_000 } }, true) });
    await flush();
    const carrier = carriers(row(container, "a1"))[0];
    expect(carrier?.textContent?.trim()).toBe("Step 2 · running");
    expect(tailEl(carrier)?.textContent).toBe("running");
    expectTailTooltip(tailEl(carrier), "message running");
    // The completion stamp arrives upstream (info.time.completed) while the
    // row is still the newest: 5_000 → 6_400 = 1s.
    setState("messages", SID, "byId", "a1", "info", "time", "completed", 6_400);
    await flush();
    // The SAME marker element (no remount), now settled — the split tracked
    // the label change instead of caching the in-flight one.
    const after = carriers(row(container, "a1"));
    expect(after.length).toBe(1);
    expect(after[0]).toBe(carrier);
    expect(carrier?.textContent?.trim()).toBe("Step 2 · elapsed 1s");
    expect(tailEl(carrier)?.textContent).toBe("elapsed 1s");
    // The tooltip followed the label on the SAME span; the block stays.
    expectTailTooltip(tailEl(carrier), "message elapsed");
    expect(carrier?.getAttribute("title")).toBe("Step 2 · elapsed 1s");
    expect(carrier?.childElementCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// S3a — the prose landmark (docs/ai/chat-activity-grouping.md, ARG-17).
//
// A `Response` caption labels the row's first text part that can carry it —
// not `synthetic`, and not a blank that a later text part has superseded —
// iff the row is a continuation row (`run().slot.index > 0`) or an activity
// group precedes that text in the row. It is an inert SIBLING rendered
// immediately before the existing PartView — never a wrapper — so the `.md`
// host is never re-created. The decision looks backward only. Appending a
// part can bring the caption in once (the first text part mounting on a
// tool-only row) or hand it over once, to a text part born after a
// never-filled one; it never re-creates or toggles a mounted caption or its
// `.md`. jsdom has no layout: these cases pin structure and node identity,
// not the caption's look (the BEFORE|AFTER frames carry that).
// ---------------------------------------------------------------------------
describe("assistant run — prose landmark (S3a, ARG-17)", () => {
  const landmarks = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-prose-landmark]"));
  /** Every prose host of `root`, in DOM order (a text part's root is `.md`). */
  const mds = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>(".md"));
  const partsOf = (r: HTMLElement) => r.querySelector<HTMLElement>(".msg-parts");
  /** A plain-answer body: inline Step chips around one text part. */
  const answerParts = (text: string) => ({
    s: mkStepPart("s", "step-start"),
    x: mkTextPart("x", text),
    f: mkStepPart("f", "step-finish", { tokens: TOK_2 }),
  });
  /** The ONE inert caption of row `r`, with its contract, immediately before
   *  the `mdIndex`-th prose host: a div carrying the fixed word, hidden from
   *  assistive tech, no control semantics and nothing focusable; the caption
   *  and the `.md` are both direct children of the row's `.msg-parts` (a
   *  sibling, never a wrapper) with no element between them. */
  function expectOneLandmarkBefore(r: HTMLElement, mdIndex: number) {
    const marks = landmarks(r);
    expect(marks.length).toBe(1);
    const mark = marks[0];
    expect(mark.tagName).toBe("DIV");
    expect(mark.textContent?.trim()).toBe("Response");
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.getAttribute("role")).toBeNull();
    expect(mark.getAttribute("tabindex")).toBeNull();
    expect(mark.childElementCount).toBe(0);
    const hosts = mds(r);
    expect(hosts.length).toBeGreaterThan(mdIndex);
    const md = hosts[mdIndex];
    expect(mark.parentElement).toBe(partsOf(r));
    expect(md.parentElement).toBe(partsOf(r));
    expect(mark.nextElementSibling).toBe(md);
    expect(md.previousElementSibling).toBe(mark);
    return mark;
  }
  const kind = (el: Element | null) => el?.getAttribute("data-kind") ?? null;

  it("[1] a continuation row [step-start, text, step-finish] after a tool row gets exactly one landmark, directly before the text — the tool row gets none", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "bash", TOK_1, 1000, 2000),
      a2: mkAssistant("a2", ["s", "x", "f"], answerParts("The answer."), { parentID: "u1" }),
    });
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    expect(row(container, "a1").dataset.runPos).toBe("head");
    const r2 = row(container, "a2");
    expect(r2.dataset.runPos).toBe("continuation");
    const mark = expectOneLandmarkBefore(r2, 0);
    // The parts keep their order: the caption sits between the inline Step
    // chips and the prose, telling "the step ended" from "here is the answer".
    expect(kind(mark.previousElementSibling)).toBe("step-start");
    expect(kind(mds(r2)[0].nextElementSibling)).toBe("step-finish");
    expect(landmarks(row(container, "a1"))).toEqual([]);
    expect(landmarks(row(container, "u1"))).toEqual([]);
  });

  it("[2] a plain single-row answer [step-start, text, step-finish] gets none", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, { u1: mkUser("u1"), a1: mkAssistant("a1", ["s", "x", "f"], answerParts("Plain answer."), { parentID: "u1" }) });
    await flush();
    const r = row(container, "a1");
    expect(r.dataset.runPos).toBe("head");
    expect(groups(r)).toEqual([]);
    expect(mds(r).length).toBe(1);
    expect(mds(r)[0].parentElement).toBe(partsOf(r));
    expect(landmarks(r)).toEqual([]);
  });

  it("[3] [activity, text] in one row gets one — after the group, before the text", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant("a1", ["t1", "x"], { t1: mkToolPart("t1", "bash", "ls"), x: mkTextPart("x", "Done.") }, { parentID: "u1" }),
    });
    await flush();
    const r = row(container, "a1");
    expect(r.dataset.runPos).toBe("head");
    expect(groups(r).length).toBe(1);
    const mark = expectOneLandmarkBefore(r, 0);
    expect(mark.previousElementSibling?.hasAttribute("data-activity")).toBe(true);
  });

  it("[4] [activity, text, activity, text] labels only the first text (the known limit)", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant(
        "a1",
        ["t1", "x1", "t2", "x2"],
        { t1: mkToolPart("t1", "bash", "ls"), x1: mkTextPart("x1", "First prose."), t2: mkToolPart("t2", "read", "a.ts"), x2: mkTextPart("x2", "Second prose.") },
        { parentID: "u1" },
      ),
    });
    await flush();
    const r = row(container, "a1");
    expect(groups(r).length).toBe(2);
    expect(mds(r).length).toBe(2);
    const mark = expectOneLandmarkBefore(r, 0);
    expect(mark.previousElementSibling).toBe(groups(r)[0]);
    // The second prose follows a group too, but the caption is once per row.
    expect(mds(r)[1].previousElementSibling).toBe(groups(r)[1]);
    expect(landmarks(r).length).toBe(1);
  });

  it("[5] a lone inline Thinking then text gets none", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant("a1", ["r", "x"], { r: mkReasoningPart("r", "let me think"), x: mkTextPart("x", "The answer.") }, { parentID: "u1" }),
    });
    await flush();
    const r = row(container, "a1");
    expect(r.dataset.runPos).toBe("head");
    expect(groups(r)).toEqual([]);
    expect(mds(r).length).toBe(1);
    expect(landmarks(r)).toEqual([]);
  });

  it("[6] a head row [text, activity] gets none — the text opens the row", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant("a1", ["x", "t1"], { x: mkTextPart("x", "Let me look."), t1: mkToolPart("t1", "bash", "ls") }, { parentID: "u1" }),
    });
    await flush();
    const r = row(container, "a1");
    expect(r.dataset.runPos).toBe("head");
    expect(groups(r).length).toBe(1);
    expect(mds(r).length).toBe(1);
    expect(mds(r)[0].previousElementSibling).toBeNull();
    expect(landmarks(r)).toEqual([]);
  });

  it("[7] streaming: text, then an appended tool keeps the same .md node (isSameNode) — no landmark, no row re-creation", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant("a1", ["x"], { x: mkTextPart("x", "Streaming") }, { parentID: "u1", time: { created: 5_000 } }),
    });
    await flush();
    const r = row(container, "a1");
    const md = mds(r)[0];
    expect(md.classList.contains("md-stream")).toBe(true);
    expect(landmarks(r)).toEqual([]);
    streamPart(SID, "a1", mkToolPart("t1", "bash", "ls"));
    await flush();
    // Backward-looking: a tool appended AFTER the prose never labels the prose.
    expect(row(container, "a1")).toBe(r);
    expect(mds(r).length).toBe(1);
    expect(mds(r)[0].isSameNode(md)).toBe(true);
    expect(landmarks(r)).toEqual([]);
    expect(groups(r).length).toBe(1);
    expect(md.nextElementSibling?.hasAttribute("data-activity")).toBe(true);
  });

  it("[8] streaming: [tool, text], then an appended tool keeps the landmark and the .md node — no toggle", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: mkAssistant("a1", ["t1", "x"], { t1: mkToolPart("t1", "bash", "ls"), x: mkTextPart("x", "Streaming") }, { parentID: "u1", time: { created: 5_000 } }),
    });
    await flush();
    const r = row(container, "a1");
    // Present from the text part's birth, on the live host.
    const md = mds(r)[0];
    expect(md.classList.contains("md-stream")).toBe(true);
    const mark = expectOneLandmarkBefore(r, 0);
    streamPart(SID, "a1", mkToolPart("t2", "read", "a.ts"));
    setState("messages", SID, "byId", "a1", "parts", "x", "text", "Streaming, still going");
    await flush();
    expect(row(container, "a1")).toBe(r);
    expect(mds(r).length).toBe(1);
    expect(mds(r)[0].isSameNode(md)).toBe(true);
    expect(groups(r).length).toBe(2);
    const after = expectOneLandmarkBefore(r, 0);
    expect(after.isSameNode(mark)).toBe(true);
  });

  it("[9] an older-row prepend that turns a head row into a continuation row adds exactly ONE landmark to the already-mounted text and keeps the .md node", async () => {
    const { container } = await mountChatView(SID);
    // The transcript window opens mid-turn: only a2 (parentID u1) is
    // resident, so the plain-answer shape is its run's head and stays bare.
    seedMessages(SID, { a2: mkAssistant("a2", ["s", "x", "f"], answerParts("The answer."), { parentID: "u1" }) });
    await flush();
    const r = row(container, "a2");
    expect(r.dataset.runPos).toBe("head");
    const md = mds(r)[0];
    expect(landmarks(r)).toEqual([]);
    // Load older: the turn's earlier tool round arrives above a2.
    prependMessage(SID, round("a1", "u1", "bash", TOK_1, 1000, 2000));
    await flush();
    expect(mids(container)).toEqual(["a1", "a2"]);
    expect(row(container, "a2")).toBe(r);
    expect(r.dataset.runPos).toBe("continuation");
    const mark = expectOneLandmarkBefore(r, 0);
    expect(mds(r)[0].isSameNode(md)).toBe(true);
    // …and the user row above that: a one-time insert, never a toggle.
    prependMessage(SID, mkUser("u1"));
    await flush();
    expect(mids(container)).toEqual(["u1", "a1", "a2"]);
    expect(row(container, "a2")).toBe(r);
    expect(landmarks(r).length).toBe(1);
    expect(landmarks(r)[0].isSameNode(mark)).toBe(true);
    expect(mds(r)[0].isSameNode(md)).toBe(true);
    expect(landmarks(row(container, "a1"))).toEqual([]);
    // The rule is an iff, not a latch: when the tool row leaves again the row
    // is the head once more and the caption goes with it — the prose stays.
    removeMessage(SID, "a1");
    await flush();
    expect(mids(container)).toEqual(["u1", "a2"]);
    expect(row(container, "a2")).toBe(r);
    expect(r.dataset.runPos).toBe("head");
    expect(landmarks(r)).toEqual([]);
    expect(mds(r)[0].isSameNode(md)).toBe(true);
  });

  /** A text part carrying the wire flag `synthetic: true` (opencode v1.18.14:
   *  set only on parts of USER messages — prompt-input expansions and
   *  reminders — so on an assistant row it is the defensive shape). */
  const syntheticText = (id: string, text: string) => ({ ...mkTextPart(id, text), synthetic: true });
  /** A tool-only row of turn u1, in flight (not settled). */
  const toolOnly = (id: string) =>
    mkAssistant(id, ["t1"], { t1: mkToolPart("t1", "bash", "ls") }, { parentID: "u1", time: { created: 5_000 } });

  it("[10] a synthetic text part before the answer is stepped over — the ONE landmark sits before the real answer; both .md nodes are kept", async () => {
    // A commit-review concern on S3a: the landmark picked the row's first
    // text part by type alone, so an inert part could have taken the
    // `Response` caption and left the real answer unlabelled.
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "bash", TOK_1, 1000, 2000),
      a2: mkAssistant(
        "a2",
        ["x0", "x1"],
        { x0: syntheticText("x0", "A synthetic notice."), x1: mkTextPart("x1", "The real answer.") },
        { parentID: "u1" },
      ),
      // A row whose ONLY text is synthetic has nothing to label.
      a3: mkAssistant(
        "a3",
        ["t", "x0"],
        { t: mkToolPart("t", "read", "a.ts"), x0: syntheticText("x0", "Synthetic only.") },
        { parentID: "u1" },
      ),
    });
    await flush();
    const r = row(container, "a2");
    expect(r.dataset.runPos).toBe("continuation");
    expect(mds(r).length).toBe(2);
    const md0 = mds(r)[0];
    const md1 = mds(r)[1];
    // The notice keeps its own .md host with no caption before it; the
    // answer carries the row's one caption.
    expect(md0.previousElementSibling?.hasAttribute("data-prose-landmark")).not.toBe(true);
    const mark = expectOneLandmarkBefore(r, 1);
    expect(mark.previousElementSibling).toBe(md0);
    const r3 = row(container, "a3");
    expect(r3.dataset.runPos).toBe("continuation");
    expect(mds(r3).length).toBe(1);
    expect(landmarks(r3)).toEqual([]);
    // An appended part re-renders the row: the same caption, the same .md
    // nodes — nothing is re-created or toggled.
    streamPart(SID, "a2", mkToolPart("t1", "bash", "ls"));
    await flush();
    expect(row(container, "a2")).toBe(r);
    expect(mds(r).length).toBe(2);
    expect(mds(r)[0]?.isSameNode(md0)).toBe(true);
    expect(mds(r)[1]?.isSameNode(md1)).toBe(true);
    expect(expectOneLandmarkBefore(r, 1).isSameNode(mark)).toBe(true);
  });

  it("[11] streaming: a text part born EMPTY on a tool-only row brings the caption at its birth — filling it keeps the SAME caption and .md node", async () => {
    // Upstream publishes a text part empty (`text-start`) and appends deltas
    // to that newest part alone. The part is never stepped over while it is
    // empty: the caption is there from birth, and the first delta re-creates
    // nothing. This is also the one way an APPEND adds the landmark — the
    // first text part mounting on a tool-only row arrives with it.
    const { container } = await mountChatView(SID);
    seedMessages(SID, { u1: mkUser("u1"), a1: toolOnly("a1") });
    await flush();
    const r = row(container, "a1");
    expect(groups(r).length).toBe(1);
    expect(mds(r)).toEqual([]);
    expect(landmarks(r)).toEqual([]);
    streamPart(SID, "a1", mkTextPart("x", ""));
    await flush();
    const md = mds(r)[0];
    expect(md.classList.contains("md-stream")).toBe(true);
    const mark = expectOneLandmarkBefore(r, 0);
    expect(mark.previousElementSibling?.hasAttribute("data-activity")).toBe(true);
    // The first delta lands: same caption element, same .md host, no toggle.
    setState("messages", SID, "byId", "a1", "parts", "x", "text", "The answer, streaming");
    await flush();
    expect(row(container, "a1")).toBe(r);
    expect(mds(r).length).toBe(1);
    expect(mds(r)[0]?.isSameNode(md)).toBe(true);
    expect(landmarks(r)[0]?.isSameNode(mark)).toBe(true);
    expectOneLandmarkBefore(r, 0);
  });

  it("[12] streaming: the same on a continuation row — a text part born EMPTY is labelled from birth and keeps its caption and .md node as it fills", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "bash", TOK_1, 1000, 2000),
      a2: mkAssistant("a2", ["s"], { s: mkStepPart("s", "step-start") }, { parentID: "u1", time: { created: 5_000 } }),
    });
    await flush();
    const r = row(container, "a2");
    expect(r.dataset.runPos).toBe("continuation");
    expect(mds(r)).toEqual([]);
    expect(landmarks(r)).toEqual([]);
    streamPart(SID, "a2", mkTextPart("x", ""));
    await flush();
    const md = mds(r)[0];
    const mark = expectOneLandmarkBefore(r, 0);
    expect(kind(mark.previousElementSibling)).toBe("step-start");
    setState("messages", SID, "byId", "a2", "parts", "x", "text", "The answer.");
    await flush();
    expect(row(container, "a2")).toBe(r);
    expect(mds(r).length).toBe(1);
    expect(mds(r)[0]?.isSameNode(md)).toBe(true);
    expect(landmarks(r)[0]?.isSameNode(mark)).toBe(true);
    expectOneLandmarkBefore(r, 0);
  });

  it("[13] a text part born EMPTY and never filled does not keep the caption — the next text part takes it over, and both .md nodes are kept", async () => {
    // The degenerate shape the review named. Upstream appends only to the
    // NEWEST text part, so once a later text part exists the blank can never
    // fill: the caption must not stay over the blank.
    const { container } = await mountChatView(SID);
    seedMessages(SID, { u1: mkUser("u1"), a1: toolOnly("a1") });
    await flush();
    const r = row(container, "a1");
    // The blank is the row's newest text part: it carries the caption …
    streamPart(SID, "a1", mkTextPart("x1", ""));
    await flush();
    const md1 = mds(r)[0];
    expectOneLandmarkBefore(r, 0);
    // … and keeps it through an appended tool (no toggle) …
    streamPart(SID, "a1", mkToolPart("t2", "read", "a.ts"));
    await flush();
    expect(groups(r).length).toBe(2);
    expect(mds(r).length).toBe(1);
    expect(mds(r)[0]?.isSameNode(md1)).toBe(true);
    expectOneLandmarkBefore(r, 0);
    // … until the real answer is born. Then exactly one caption — after the
    // second activity group, before the answer. The blank part has lost its
    // own and keeps its .md host.
    streamPart(SID, "a1", mkTextPart("x2", "The real answer."));
    await flush();
    expect(row(container, "a1")).toBe(r);
    expect(mds(r).length).toBe(2);
    expect(mds(r)[0]?.isSameNode(md1)).toBe(true);
    const mark = expectOneLandmarkBefore(r, 1);
    expect(mark.previousElementSibling).toBe(groups(r)[1]);
    expect(mds(r)[0].previousElementSibling).toBe(groups(r)[0]);
  });

  it("[14] a loaded row [blank text, answer] labels the answer — whitespace-only counts as blank", async () => {
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "bash", TOK_1, 1000, 2000),
      a2: mkAssistant(
        "a2",
        ["x1", "x2"],
        { x1: mkTextPart("x1", " \n"), x2: mkTextPart("x2", "The real answer.") },
        { parentID: "u1" },
      ),
    });
    await flush();
    const r = row(container, "a2");
    expect(r.dataset.runPos).toBe("continuation");
    expect(mds(r).length).toBe(2);
    const md1 = mds(r)[0];
    const md2 = mds(r)[1];
    const mark = expectOneLandmarkBefore(r, 1);
    expect(mark.previousElementSibling).toBe(md1);
    expect(mds(r)[0]?.isSameNode(md1)).toBe(true);
    expect(mds(r)[1]?.isSameNode(md2)).toBe(true);
  });

  it("[15] the boundary — a blank that is still the row's NEWEST text part is never stepped over, even on a settled row (current behaviour, a known limit)", async () => {
    // The rule keys on "a later text part exists", never on settledness:
    // `settled()` has a POSITIONAL disjunct (a row that is not the newest
    // renders settled), so keying on it would take the caption from a part
    // that is still streaming and bring it back at the first delta — a toggle.
    // The cost is this shape: a row that ended before its first delta (an
    // empty stop) keeps a settled blank as its only text, and a settled blank
    // renders NO `.md` at all (splitMermaid yields no segment for ""), so the
    // caption sits alone. Pinned as the CURRENT behaviour so that changing it
    // is a deliberate step — a known limit in the docs, not a goal.
    const { container } = await mountChatView(SID);
    seedMessages(SID, {
      u1: mkUser("u1"),
      a1: round("a1", "u1", "bash", TOK_1, 1000, 2000),
      a2: mkAssistant("a2", ["x"], { x: mkTextPart("x", "") }, { parentID: "u1" }),
    });
    await flush();
    const r = row(container, "a2");
    expect(r.dataset.runPos).toBe("continuation");
    expect(mds(r)).toEqual([]);
    expect(landmarks(r).length).toBe(1);
    expect(landmarks(r)[0].parentElement).toBe(partsOf(r));
  });
});
