import { describe, expect, it } from "vitest";
import {
  SYNTHETIC_MARKER_PREFIX,
  firstAuthoredText,
  hasAuthoredText,
  msgTextAuthored,
  msgTextOnly,
  msgTextWithThinking,
  showsSyntheticMarker,
  syntheticLabel,
} from "../../src/lib/msgText";

// Build a MessageLike from an ordered list of [type, text] tuples — matches the
// { partOrder: string[]; parts: Record<string, any> } shape the helpers read
// (and the shape ChatView's old msgText consumed).
function msg(parts: [string, string][]): { partOrder: string[]; parts: Record<string, any> } {
  const partOrder: string[] = [];
  const map: Record<string, any> = {};
  parts.forEach(([type, text], i) => {
    const id = `p${i}`;
    map[id] = { id, type, text };
    partOrder.push(id);
  });
  return { partOrder, parts: map };
}

describe("msgTextOnly (left-click copy / retry target)", () => {
  it("drops reasoning parts and keeps only text", () => {
    const m = msg([
      ["text", "Hello"],
      ["reasoning", "secret deliberation"],
      ["text", "World"],
    ]);
    expect(msgTextOnly(m)).toBe("Hello\nWorld");
  });

  it("returns empty for a message with no text parts", () => {
    expect(msgTextOnly(msg([["reasoning", "only thinking"]]))).toBe("");
    expect(msgTextOnly(msg([]))).toBe("");
  });
});

describe("msgTextWithThinking (right-click copy target)", () => {
  it("wraps a single reasoning part in one <think>…</think>", () => {
    const m = msg([
      ["text", "Hello"],
      ["reasoning", "Let me consider…"],
      ["text", "World"],
    ]);
    expect(msgTextWithThinking(m)).toBe("Hello\n<think>Let me consider…</think>\nWorld");
  });

  it("wraps a run of CONSECUTIVE reasoning parts in a single wrapper, joined by newline", () => {
    const m = msg([
      ["text", "A"],
      ["reasoning", "r1"],
      ["reasoning", "r2"],
      ["text", "B"],
    ]);
    expect(msgTextWithThinking(m)).toBe("A\n<think>r1\nr2</think>\nB");
  });

  it("gives each non-contiguous reasoning run its own wrapper, preserving order", () => {
    const m = msg([
      ["text", "one"],
      ["reasoning", "think1"],
      ["text", "two"],
      ["reasoning", "think2a"],
      ["reasoning", "think2b"],
      ["text", "three"],
    ]);
    expect(msgTextWithThinking(m)).toBe(
      "one\n<think>think1</think>\ntwo\n<think>think2a\nthink2b</think>\nthree",
    );
  });

  it("wraps reasoning at the start and end of the message (no leading/trailing text)", () => {
    const m = msg([
      ["reasoning", "preamble"],
      ["text", "body"],
      ["reasoning", "epilogue"],
    ]);
    expect(msgTextWithThinking(m)).toBe("<think>preamble</think>\nbody\n<think>epilogue</think>");
  });

  it("a lone reasoning part with no surrounding text still gets its own wrapper", () => {
    expect(msgTextWithThinking(msg([["reasoning", "only thinking"]]))).toBe("<think>only thinking</think>");
  });
});

describe("text-only parity (retry unchanged)", () => {
  it("both helpers return identical output when there is no reasoning", () => {
    const m = msg([
      ["text", "alpha"],
      ["text", "beta"],
    ]);
    expect(msgTextOnly(m)).toBe("alpha\nbeta");
    expect(msgTextWithThinking(m)).toBe("alpha\nbeta");
  });

  it("empty message (no text/reasoning parts) yields empty string from both", () => {
    expect(msgTextOnly(msg([]))).toBe("");
    expect(msgTextWithThinking(msg([]))).toBe("");
  });

  it("ignores non-text/non-reasoning parts (e.g. tool-use) in both helpers", () => {
    const m = msg([
      ["text", "before"],
      ["tool", '{"command":"ls"}'],
      ["text", "after"],
    ]);
    expect(msgTextOnly(m)).toBe("before\nafter");
    expect(msgTextWithThinking(m)).toBe("before\nafter");
  });

  it("a tool part breaks a reasoning run into separate wrappers", () => {
    const m = msg([
      ["reasoning", "r1"],
      ["tool", "x"],
      ["reasoning", "r2"],
      ["text", "done"],
    ]);
    expect(msgTextWithThinking(m)).toBe("<think>r1</think>\n<think>r2</think>\ndone");
  });
});

// ── Authored projection (docs/ai/chat-authored-projection.md) ──────────────
// A text part flagged `synthetic: true` on the wire was injected by OpenCode
// (prompt-input expansions, reminders, the compaction nudge), not typed by the
// operator. It stays in the data; the helpers below are what the user-row
// render, the Copy/Retry payloads and the navigator label read instead.
// Wording is never spelled out here: the marker prefix is imported, so an
// operator pick of another candidate stays a one-constant change.

// Parts for the authored-projection cases: each carries its own id and any
// extra fields (the wire flag, a file's name).
function msgx(parts: any[]): { partOrder: string[]; parts: Record<string, any> } {
  const partOrder: string[] = [];
  const map: Record<string, any> = {};
  for (const p of parts) {
    map[p.id] = p;
    partOrder.push(p.id);
  }
  return { partOrder, parts: map };
}
const text = (id: string, body: string, extra: Record<string, any> = {}) => ({ id, type: "text", text: body, ...extra });
const flagged = (id: string, body: string) => text(id, body, { synthetic: true });
const file = (id: string) => ({ id, type: "file", mime: "text/plain", filename: "notes.txt", url: "data:text/plain;base64,TGUA=" });
const tool = (id: string) => ({ id, type: "tool", tool: "bash", state: { status: "completed" } });
const reasoning = (id: string) => ({ id, type: "reasoning", text: "thinking" });

// The navigator label BEFORE the authored projection (createNavigator
// turnText at the commit that introduced the projection), transcribed here as
// the parity oracle: firstAuthoredText must be this transform, applied to the
// first UNFLAGGED text part.
function legacyTurnText(m: { partOrder: string[]; parts: Record<string, any> }): string {
  const pid = (m.partOrder || []).find((id: string) => m.parts[id]?.type === "text");
  const t = (pid && m.parts[pid]?.text) || "";
  return t.replace(/\s+/g, " ").trim().slice(0, 140) || "(message)";
}

describe("authored projection — msgTextAuthored / hasAuthoredText", () => {
  it("mixed row: drops the flagged text part and keeps the authored text in partOrder", () => {
    const m = msgx([
      text("p0", "Summarize the risks"),
      flagged("p1", "Plan mode has ended: the next run is a build run."),
      text("p2", "Check them against the notes"),
      file("p3"),
    ]);
    expect(msgTextAuthored(m)).toBe("Summarize the risks\nCheck them against the notes");
    expect(hasAuthoredText(m)).toBe(true);
    // The legacy helper still reads everything: the data is unchanged.
    expect(msgTextOnly(m)).toBe(
      "Summarize the risks\nPlan mode has ended: the next run is a build run.\nCheck them against the notes",
    );
  });

  it("injected-only row: no authored text at all", () => {
    const m = msgx([flagged("p0", "Continue if you have next steps.")]);
    expect(msgTextAuthored(m)).toBe("");
    expect(hasAuthoredText(m)).toBe(false);
  });

  it("flagless parity: byte-equal to msgTextOnly whenever nothing is flagged", () => {
    const cases = [
      msgx([]),
      msgx([text("p0", "alpha"), text("p1", "beta")]),
      msgx([text("p0", "  padded  ")]),
      msgx([text("p0", "   "), text("p1", "later")]),
      msgx([text("p0", "before"), tool("p1"), text("p2", "after")]),
      msgx([file("p0")]),
      msgx([reasoning("p0")]),
    ];
    for (const m of cases) expect(msgTextAuthored(m)).toBe(msgTextOnly(m));
  });

  it("`synthetic: false` is authored — the flag read is truthy, like the one existing read", () => {
    const m = msgx([text("p0", "typed", { synthetic: false }), flagged("p1", "injected")]);
    expect(msgTextAuthored(m)).toBe("typed");
    expect(msgTextOnly(m)).toBe("typed\ninjected");
  });

  it("ids missing from parts are skipped, as groupParts does", () => {
    const m = { partOrder: ["ghost", "p0"], parts: { p0: { id: "p0", type: "text", text: "typed" } } };
    expect(msgTextAuthored(m)).toBe("typed");
    expect(hasAuthoredText(m)).toBe(true);
  });
});

describe("authored projection — firstAuthoredText (the navigator label transform)", () => {
  it("is the legacy turnText transform: whitespace-collapsed, trimmed, cut at 140", () => {
    expect(firstAuthoredText(msgx([text("p0", "  Hello\n\t world  ")]))).toBe("Hello world");
    expect(firstAuthoredText(msgx([text("p0", "a".repeat(140))]))).toBe("a".repeat(140));
    expect(firstAuthoredText(msgx([text("p0", "a".repeat(141))]))).toBe("a".repeat(140));
    expect(firstAuthoredText(msgx([]))).toBe("");
  });

  it("flagless parity: same label as the legacy transform (which falls back to \"(message)\")", () => {
    const cases = [
      msgx([text("p0", "Ship   the\nfix today")]),
      msgx([text("p0", "   ")]),
      msgx([text("p0", "   "), text("p1", "later prose")]),
      msgx([file("p0"), text("p1", "after the chip")]),
      msgx([file("p0")]),
      msgx([]),
    ];
    for (const m of cases) expect(firstAuthoredText(m) || "(message)").toBe(legacyTurnText(m));
  });

  it("steps over a flagged first text part to the first authored one (both mixed orders)", () => {
    // Flagged first: the legacy label was the injected text.
    const flaggedFirst = msgx([flagged("p0", "<system-reminder>read the plan</system-reminder>"), text("p1", "Ship   the fix")]);
    expect(legacyTurnText(flaggedFirst)).toBe("<system-reminder>read the plan</system-reminder>");
    expect(firstAuthoredText(flaggedFirst)).toBe("Ship the fix");
    // Authored first: the label is the authored text either way.
    const authoredFirst = msgx([text("p0", "Summarize the risks"), flagged("p1", "injected")]);
    expect(firstAuthoredText(authoredFirst)).toBe("Summarize the risks");
    expect(legacyTurnText(authoredFirst)).toBe("Summarize the risks");
  });

  it("is \"\" when every text part is flagged (the caller decides the fallback)", () => {
    expect(firstAuthoredText(msgx([flagged("p0", "nudge")]))).toBe("");
  });
});

describe("authored projection — syntheticLabel", () => {
  it("is null when the message carries no flagged TEXT part", () => {
    expect(syntheticLabel(msgx([text("p0", "typed")]))).toBeNull();
    expect(syntheticLabel(msgx([]))).toBeNull();
    // The flag on a non-text part is not a flagged text part.
    expect(syntheticLabel(msgx([{ id: "p0", type: "file", filename: "x.txt", synthetic: true }]))).toBeNull();
  });

  it("is `prefix · preview`: the first non-blank line, whitespace-collapsed", () => {
    const m = msgx([flagged("p0", "\n\n   Plan mode has ended:\tthe next run\nis a build run.  ")]);
    expect(syntheticLabel(m)).toBe(`${SYNTHETIC_MARKER_PREFIX} · Plan mode has ended: the next run`);
  });

  it("cuts a long preview at 120 characters with an ellipsis, after collapsing whitespace", () => {
    const long = "word ".repeat(30).trim(); // 149 chars once collapsed
    const label = syntheticLabel(msgx([flagged("p0", long)]));
    expect(label).toBe(`${SYNTHETIC_MARKER_PREFIX} · ${long.slice(0, 120)}…`);
    expect(label!.length).toBe(SYNTHETIC_MARKER_PREFIX.length + 3 + 120 + 1);
    // Exactly 120 is not cut.
    expect(syntheticLabel(msgx([flagged("p0", "x".repeat(120))]))).toBe(`${SYNTHETIC_MARKER_PREFIX} · ${"x".repeat(120)}`);
  });

  it("reads the first flagged part that has a non-blank line, in partOrder", () => {
    const m = msgx([flagged("p0", "   "), flagged("p1", "second"), flagged("p2", "third")]);
    expect(syntheticLabel(m)).toBe(`${SYNTHETIC_MARKER_PREFIX} · second`);
  });

  it("falls back to the bare prefix when every flagged text is blank", () => {
    expect(syntheticLabel(msgx([flagged("p0", "  \n "), flagged("p1", "")]))).toBe(SYNTHETIC_MARKER_PREFIX);
  });
});

describe("authored projection — showsSyntheticMarker (one predicate for the row and the dot)", () => {
  it.each([
    ["injected-only", [flagged("p0", "nudge")], true],
    ["mixed: authored then flagged", [text("p0", "typed"), flagged("p1", "nudge")], false],
    ["mixed: flagged then authored", [flagged("p0", "nudge"), text("p1", "typed")], false],
    ["file chip + flagged", [file("p0"), flagged("p1", "nudge")], false],
    ["flagged + file chip", [flagged("p0", "nudge"), file("p1")], false],
    ["whitespace-only authored text + flagged", [text("p0", "  \n "), flagged("p1", "nudge")], true],
    ["empty-string authored text + flagged", [text("p0", ""), flagged("p1", "nudge")], true],
    ["flagged + `synthetic: false` text", [flagged("p0", "nudge"), text("p1", "typed", { synthetic: false })], false],
    ["tool + flagged", [tool("p0"), flagged("p1", "nudge")], false],
    ["reasoning + flagged", [reasoning("p0"), flagged("p1", "nudge")], false],
    ["flagless text", [text("p0", "typed")], false],
    ["flagless blank text", [text("p0", "  ")], false],
    ["part-less", [], false],
    ["file only", [file("p0")], false],
  ] as const)("%s", (_name, parts, want) => {
    expect(showsSyntheticMarker(msgx([...parts]))).toBe(want);
  });

  it("skips ids missing from parts, as groupParts does", () => {
    const nudge = { id: "p0", type: "text", text: "nudge", synthetic: true };
    expect(showsSyntheticMarker({ partOrder: ["ghost", "p0"], parts: { p0: nudge } })).toBe(true);
    expect(showsSyntheticMarker({ partOrder: ["ghost", "p0"], parts: { p0: { ...nudge, synthetic: false, text: "typed" } } })).toBe(false);
    expect(showsSyntheticMarker({ partOrder: ["ghost"], parts: {} })).toBe(false);
  });

  it("agrees with syntheticLabel: a marker row always has a label", () => {
    const rows = [
      msgx([flagged("p0", "nudge")]),
      msgx([text("p0", "  "), flagged("p1", "nudge")]),
      msgx([flagged("p0", "")]),
    ];
    for (const m of rows) {
      expect(showsSyntheticMarker(m)).toBe(true);
      expect(syntheticLabel(m)).not.toBeNull();
    }
  });
});
