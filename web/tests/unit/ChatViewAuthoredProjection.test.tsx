// @vitest-environment jsdom
//
// Authored projection — USER rows show the operator's authored text only
// (docs/ai/chat-authored-projection.md).
//
// A text part flagged `synthetic: true` on the wire was injected by OpenCode
// (a prompt-input expansion, a reminder, the compaction nudge). It stays in
// the data — the store, Inspect, export and fork read every part — but a user
// row does not render it, does not copy or re-send it, and a row left with
// nothing visible shows ONE inert one-line marker instead.
//
// What these tests pin, through the mounted ChatView:
//   - render: flagged text absent on user rows, everything else in place
//     (authored text, the file chip); present on assistant rows (scoped);
//   - the marker: exactly one, inert, inside the row's `.msg-parts` body;
//     never on a flagless, part-less, blank or file-only row, and never on
//     an assistant or role-less row (the marker is role-gated like the
//     filter);
//   - row identity: ids, order and the `.msg` → `.chat-content` parent
//     contract are untouched, and an in-place part update keeps the row;
//   - actions: Copy (tap and hold) writes authored text only; Copy and Retry
//     are OFFERED only on user rows that have authored text (a marker row has
//     neither button); the user-row Copy label does not promise reasoning;
//   - in place: a part-less user row that receives its authored text keeps its
//     row and gains Copy and Retry; a row whose flagged part arrives first
//     shows the marker until the authored part lands, then yields — and on
//     that row both payloads carry the authored text only.
//
// Messages and parts are built as LOCAL literals (the harness `mkUser` is
// part-less and its `mkTextPart` takes no extra field): the harness itself is
// a pin input for byte-unchanged tests and is not edited. Its exported mount
// and seed helpers are reused as-is. The marker wording is imported, never
// spelled out.
import "./_chatRowHarness";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, waitFor } from "@solidjs/testing-library";
import { fireEvent } from "@testing-library/dom";
import {
  installClipboardSpy,
  mkAssistant,
  mountChatView,
  seedMessages,
  setupRowGlobals,
  teardownRowGlobals,
  streamPart,
} from "./_chatRowHarness";
import { SYNTHETIC_MARKER_PREFIX } from "../../src/lib/msgText";
import { __resetOutboxForTests } from "../../src/lib/outbox";
import { __resetSendActionStatusForTests, sendActionsFor } from "../../src/lib/sendActionStatus";
import { setState } from "../../src/sync/store";

const SID = "s-authored";
const AUTHORED = "Summarize the open risks in the lexer.";
const EXPANSION = "Plan mode has ended: the next run is a build run.";
const NUDGE = "Continue if you have next steps, or stop and ask for clarification.";
const MARKER = `${SYNTHETIC_MARKER_PREFIX} · ${NUDGE}`;

// Flush Solid's batched effects + scheduled microtasks before the next query.
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const text = (id: string, body: string, extra: Record<string, any> = {}) => ({ id, type: "text", text: body, ...extra });
const flagged = (id: string, body: string) => text(id, body, { synthetic: true });
const file = (id: string, filename = "notes.txt") => ({
  id,
  type: "file",
  mime: "text/plain",
  filename,
  url: "data:text/plain;base64,TGUA=",
});

// A user message carrying parts. The envelope mirrors mkAssistant's; the role
// is explicit because the projection's role read is strict.
function user(id: string, parts: any[]): any {
  return {
    id,
    info: { id, sessionID: SID, role: "user", time: { created: 1000, completed: 2000 } },
    partOrder: parts.map((p) => p.id),
    parts: Object.fromEntries(parts.map((p) => [p.id, p])),
  };
}

// The fixture's transcript shape: a mixed row (authored text, a file chip, a
// flagged expansion), an answer, an injected-only row, an answer.
const MIXED = user("u1", [text("u1p", AUTHORED), file("u1f"), flagged("u1r", EXPANSION)]);
const INJECTED_ONLY = user("u2", [flagged("u2c", NUDGE)]);
const ANSWER = (id: string, parentID: string) =>
  mkAssistant(id, ["s1", "x1", "f1"], {
    s1: { id: "s1", type: "step-start" },
    x1: text("x1", "Two risks stand out."),
    f1: { id: "f1", type: "step-finish" },
  }, { parentID });

async function mountRows(byId: Record<string, any>) {
  const utils = await mountChatView(SID);
  seedMessages(SID, byId);
  await flush();
  return utils;
}

const row = (root: HTMLElement, id: string) => root.querySelector(`[data-mid="${id}"]`) as HTMLElement;
const mdTexts = (el: Element) => [...el.querySelectorAll(".md")].map((n) => (n.textContent || "").trim());
const markers = (el: Element | Document) => [...el.querySelectorAll("[data-synthetic-marker]")];
const retryCount = (el: Element) => el.querySelectorAll('button[aria-label="Retry"]').length;
const copyBtn = (el: Element) => el.querySelector("button.msg-copy") as HTMLButtonElement | null;
const copyCount = (el: Element) => el.querySelectorAll("button.msg-copy").length;

beforeEach(() => {
  setupRowGlobals();
});
afterEach(() => {
  teardownRowGlobals();
  setState("messages", SID, undefined as any);
  setState("messagesDelivered", SID, undefined as any);
  setState("messagesError", SID, undefined as any);
  cleanup();
});

describe("authored projection — user rows render authored text only", () => {
  it("mixed row: the flagged text is not rendered; the authored text and the file chip stay, in order", async () => {
    const { container } = await mountRows({ u1: MIXED });
    const r = row(container, "u1");
    expect(r).toBeTruthy();

    expect(mdTexts(r)).toEqual([AUTHORED]);
    const chip = r.querySelector('.msg-parts [class*="file-chip"]') as HTMLElement | null;
    expect(chip?.textContent).toContain("notes.txt");
    // Chronological order is kept (D3 of the row grouping): text, then chip.
    const md = r.querySelector(".md") as HTMLElement;
    expect(md.compareDocumentPosition(chip as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The injected expansion is nowhere in the row, and no marker replaces it.
    expect(r.textContent).not.toContain("Plan mode has ended");
    expect(markers(r)).toHaveLength(0);
  });

  it("injected-only row: exactly one inert marker replaces the text", async () => {
    const { container } = await mountRows({ u2: INJECTED_ONLY });
    const r = row(container, "u2");
    expect(r).toBeTruthy();

    expect(mdTexts(r)).toEqual([]);
    // The flagged text is gone as message BODY (no `.md` host renders it);
    // it survives only as the marker's clipped preview, asserted below.
    const found = markers(r);
    expect(found).toHaveLength(1);
    const marker = found[0] as HTMLElement;
    // The marker carries the flagged text only as its clipped PREVIEW.
    expect(marker.textContent).toBe(MARKER);
    // Inert: no semantics, no focus stop, no tooltip, and not hidden from
    // assistive tech — it is the row's only content.
    for (const attr of ["role", "tabindex", "title", "aria-hidden"]) {
      expect(marker.hasAttribute(attr), attr).toBe(false);
    }
    // It renders inside the row's deferred body: the `.msg[data-mid]` element
    // is still the row (ARG-1), and the marker sits in `.msg-parts`.
    expect(marker.parentElement?.classList.contains("msg-parts")).toBe(true);
    // The head still names the recorded role.
    expect(r.querySelector(".msg-role")?.textContent).toBe("You");
  });

  it("a whitespace-only authored text beside a flagged part still shows the marker (nothing else is visible)", async () => {
    const { container } = await mountRows({
      u2: user("u2", [text("u2a", "  \n "), flagged("u2c", NUDGE)]),
    });
    const r = row(container, "u2");
    expect(markers(r)).toHaveLength(1);
    expect((markers(r)[0] as HTMLElement).textContent).toBe(MARKER);
  });

  it("no marker on rows that are not injected-only: plain text, blank text, part-less, file-only, `synthetic: false`", async () => {
    const { container } = await mountRows({
      a: user("a", [text("p", "typed")]),
      b: user("b", [text("p", "   ")]),
      c: user("c", []),
      d: user("d", [file("p")]),
      e: user("e", [text("p", "typed", { synthetic: false })]),
    });
    expect(markers(container)).toHaveLength(0);
    for (const id of ["a", "b", "c", "d", "e"]) expect(row(container, id)).toBeTruthy();
  });

  it("a flagged text part on an ASSISTANT row still renders (the projection is user-row scoped)", async () => {
    const { container } = await mountRows({
      a1: mkAssistant("a1", ["x1", "x2"], { x1: text("x1", "answer"), x2: flagged("x2", EXPANSION) }),
    });
    const r = row(container, "a1");
    expect(mdTexts(r)).toEqual(["answer", EXPANSION]);
    expect(markers(r)).toHaveLength(0);
  });

  it("no marker on an ASSISTANT row whose ONLY text part is flagged: the text still renders", async () => {
    // msgText.showsSyntheticMarker reads the parts alone, so this shape
    // satisfies it. The row render role-gates the marker like the filter: an
    // assistant row renders its flagged text and never the marker above it.
    const { container } = await mountRows({
      a1: mkAssistant("a1", ["x1"], { x1: flagged("x1", NUDGE) }),
    });
    const r = row(container, "a1");
    expect(r).toBeTruthy();
    expect(mdTexts(r)).toEqual([NUDGE]);
    expect(markers(r)).toHaveLength(0);
    // The marker wording is nowhere in the row.
    expect(r.textContent).not.toContain(SYNTHETIC_MARKER_PREFIX);
  });

  it("no marker on a ROLE-LESS row whose ONLY text part is flagged: the text still renders", async () => {
    // `info` carries no role at all. The role read is strict, so the row takes
    // the pre-projection path: its text renders and no marker mounts.
    const roleless = {
      id: "n1",
      info: { id: "n1", sessionID: SID, time: { created: 1000, completed: 2000 } },
      partOrder: ["x1"],
      parts: { x1: flagged("x1", NUDGE) },
    };
    const { container } = await mountRows({ n1: roleless });
    const r = row(container, "n1");
    expect(r).toBeTruthy();
    expect(mdTexts(r)).toEqual([NUDGE]);
    expect(markers(r)).toHaveLength(0);
    // The marker wording is nowhere in the row.
    expect(r.textContent).not.toContain(SYNTHETIC_MARKER_PREFIX);
  });

  it("rows keep their ids and order; the marker row is still a direct child of .chat-content", async () => {
    const { container } = await mountRows({
      u1: MIXED,
      a1: ANSWER("a1", "u1"),
      u2: INJECTED_ONLY,
      a2: ANSWER("a2", "u2"),
    });
    expect([...container.querySelectorAll(".msg[data-mid]")].map((n) => n.getAttribute("data-mid"))).toEqual([
      "u1",
      "a1",
      "u2",
      "a2",
    ]);
    // The `.msg` wrapper contract (no element inserted above a row).
    for (const id of ["u1", "a1", "u2", "a2"]) {
      expect(row(container, id).parentElement?.classList.contains("chat-content")).toBe(true);
    }
    expect(markers(container)).toHaveLength(1);
  });

  it("Inspect still shows the flagged part, with `synthetic: true`", async () => {
    const { container } = await mountRows({ u1: MIXED });
    fireEvent.click(row(container, "u1").querySelector('button[aria-label="Inspect"]') as HTMLButtonElement);
    await flush();
    const panel = row(container, "u1").querySelector(".msg-inspect") as HTMLElement | null;
    expect(panel).toBeTruthy();
    const out = JSON.parse(panel!.textContent as string);
    expect(out.summary.role).toBe("user");
    expect(out.parts.map((p: any) => p.type)).toEqual(["text", "file", "text"]);
    expect(out.parts[2].text).toBe(EXPANSION);
    expect(out.parts[2].synthetic).toBe(true);
    expect("synthetic" in out.parts[0]).toBe(false);
  });
});

describe("authored projection — Copy and Retry use authored text only", () => {
  it("tap Copy and hold/right-click Copy on the mixed row write the authored text only", async () => {
    const writes = installClipboardSpy();
    const { container } = await mountRows({ u1: MIXED });
    const btn = copyBtn(row(container, "u1"))!;
    expect(btn).toBeTruthy();

    fireEvent.pointerDown(btn);
    fireEvent.click(btn);
    expect(writes).toEqual([AUTHORED]);

    fireEvent.contextMenu(btn);
    expect(writes).toEqual([AUTHORED, AUTHORED]);
  });

  it("the injected-only row offers NO Copy button: there is no authored text to copy", async () => {
    const writes = installClipboardSpy();
    const { container } = await mountRows({ u2: INJECTED_ONLY });
    const r = row(container, "u2");
    // The affordance is gone, not merely inert: a button that stayed enabled
    // and silently wrote nothing read as a broken Copy.
    expect(copyBtn(r)).toBeNull();
    // The rest of the row's action cluster is untouched.
    expect(r.querySelector('button[aria-label="Inspect"]')).toBeTruthy();
    expect(r.querySelector('button[aria-label="Fork"]')).toBeTruthy();
    // The controller guard behind the button stays pinned at its own seam
    // (createMessageActionsText.test.ts): a user row with no authored text
    // issues no clipboard write on either Copy path.
    expect(writes).toEqual([]);
  });

  it("Copy is offered exactly on user rows that have authored text to copy; assistant rows keep theirs", async () => {
    const { container } = await mountRows({
      m: user("m", [text("p", AUTHORED), file("f"), flagged("r", EXPANSION)]),
      i: user("i", [flagged("c", NUDGE)]),
      f: user("f", [file("p")]),
      n: user("n", []),
      b: user("b", [text("p", "   ")]),
      a: ANSWER("a", "m"),
      // An assistant row with NO text part at all (reasoning only): the gate
      // is scoped to user rows, not to "has text", so Copy stays.
      t: mkAssistant("t", ["r1"], { r1: { id: "r1", type: "reasoning", text: "thinking" } }),
    });
    for (const id of ["m", "i", "f", "n", "b", "a", "t"]) expect(row(container, id), id).toBeTruthy();
    expect(copyCount(row(container, "m"))).toBe(1);
    // The same predicate as the Retry gate (msgText.hasAuthoredText): the
    // injected-only, file-only, part-less and blank rows have nothing to copy.
    for (const id of ["i", "f", "n", "b"]) expect(copyCount(row(container, id)), id).toBe(0);
    for (const id of ["a", "t"]) expect(copyCount(row(container, id)), id).toBe(1);
  });

  it("Retry is offered exactly on user rows that have authored text to re-send", async () => {
    const { container } = await mountRows({
      m: user("m", [text("p", AUTHORED), file("f"), flagged("r", EXPANSION)]),
      i: user("i", [flagged("c", NUDGE)]),
      f: user("f", [file("p")]),
      n: user("n", []),
      b: user("b", [text("p", "   ")]),
      a: ANSWER("a", "m"),
    });
    for (const id of ["m", "i", "f", "n", "b", "a"]) expect(row(container, id), id).toBeTruthy();
    expect(retryCount(row(container, "m"))).toBe(1);
    // File-only, part-less and blank rows lose a Retry that could only ever
    // re-send an empty prompt (sendText's admission guard already refused it).
    for (const id of ["i", "f", "n", "b", "a"]) expect(retryCount(row(container, id)), id).toBe(0);
  });

  it("the Copy label on a user row does not promise reasoning; an assistant row keeps the gesture hint", async () => {
    // Every Copy path on a user row — tap, hold, right-click — writes the
    // same authored text (createMessageActions), so a hold/right-click hint
    // there would promise something the button never does.
    const { container } = await mountRows({ u1: MIXED, a1: ANSWER("a1", "u1") });
    const userBtn = copyBtn(row(container, "u1"))!;
    expect(userBtn.getAttribute("data-tip")).toBe("Copy message");
    expect(userBtn.getAttribute("aria-label")).toBe("Copy message");
    // On an assistant row the hint is accurate: a tap copies the text, a
    // hold or right-click includes the reasoning.
    const asstBtn = copyBtn(row(container, "a1"))!;
    expect(asstBtn.getAttribute("data-tip")).toBe("Copy · hold or right-click for thinking");
    expect(asstBtn.getAttribute("aria-label")).toBe("Copy message text; hold or right-click to include reasoning");
  });
});

describe("authored projection — row identity across in-place updates", () => {
  it("streaming a flagged part onto a user row in place keeps the row and leaves the projection right", async () => {
    const { container } = await mountRows({ u1: user("u1", [text("p", AUTHORED)]) });
    const before = row(container, "u1");
    expect(mdTexts(before)).toEqual([AUTHORED]);

    streamPart(SID, "u1", flagged("r", EXPANSION));
    await flush();

    const after = row(container, "u1");
    expect(after).toBe(before); // reference-equal — row NOT remounted
    expect(mdTexts(after)).toEqual([AUTHORED]);
    expect(after.textContent).not.toContain("Plan mode has ended");
    expect(markers(after)).toHaveLength(0);
  });

  it("a part-less user row gains the marker when its flagged part arrives in place — once, same row", async () => {
    const { container } = await mountRows({ u2: user("u2", []) });
    const before = row(container, "u2");
    expect(markers(before)).toHaveLength(0);

    streamPart(SID, "u2", flagged("c", NUDGE));
    await flush();

    const after = row(container, "u2");
    expect(after).toBe(before); // reference-equal — row NOT remounted
    expect(markers(after)).toHaveLength(1);
    expect((markers(after)[0] as HTMLElement).textContent).toBe(MARKER);
  });

  it("a part-less user row that receives its AUTHORED text in place keeps the row and gains Copy and Retry", async () => {
    const { container } = await mountRows({ u1: user("u1", []) });
    const before = row(container, "u1");
    expect(before).toBeTruthy();
    // Nothing has arrived: no marker (the row is part-less, not injected-only)
    // and nothing to copy or re-send.
    expect(markers(before)).toHaveLength(0);
    expect(copyCount(before)).toBe(0);
    expect(retryCount(before)).toBe(0);

    streamPart(SID, "u1", text("p", AUTHORED));
    await flush();

    const after = row(container, "u1");
    expect(after).toBe(before); // reference-equal — row NOT remounted
    expect(mdTexts(after)).toEqual([AUTHORED]);
    expect(markers(after)).toHaveLength(0);
    expect(copyCount(after)).toBe(1);
    expect(retryCount(after)).toBe(1);
  });

  it("flagged part first, authored part second: the marker yields and Copy and Retry arrive, on the same row", async () => {
    const { container } = await mountRows({ u1: user("u1", []) });
    const before = row(container, "u1");
    expect(before).toBeTruthy();

    // The in-flight shape (design note, Limits): the flagged part is on the
    // wire, the authored one is not yet. The row is injected-only.
    streamPart(SID, "u1", flagged("c", NUDGE));
    await flush();
    const mid = row(container, "u1");
    expect(mid).toBe(before); // reference-equal — row NOT remounted
    expect(markers(mid)).toHaveLength(1);
    expect((markers(mid)[0] as HTMLElement).textContent).toBe(MARKER);
    expect(copyCount(mid)).toBe(0);
    expect(retryCount(mid)).toBe(0);

    // The authored part lands after it: one marker too many would be a lie
    // about who typed the row, so the marker goes and both affordances arrive.
    streamPart(SID, "u1", text("p", AUTHORED));
    await flush();
    const after = row(container, "u1");
    expect(after).toBe(before); // reference-equal — row NOT remounted
    expect(markers(after)).toHaveLength(0);
    expect(mdTexts(after)).toEqual([AUTHORED]);
    expect(after.textContent).not.toContain(NUDGE);
    expect(copyCount(after)).toBe(1);
    expect(retryCount(after)).toBe(1);
  });

  it("on the flagged-first row, Copy and Retry carry the authored text only", async () => {
    const writes = installClipboardSpy();
    const { container } = await mountRows({ u1: user("u1", []) });
    streamPart(SID, "u1", flagged("c", NUDGE));
    await flush();
    streamPart(SID, "u1", text("p", AUTHORED));
    await flush();
    const r = row(container, "u1");

    const btn = copyBtn(r)!;
    fireEvent.pointerDown(btn);
    fireEvent.click(btn);
    expect(writes).toEqual([AUTHORED]);

    try {
      // The row's Retry runs the real resendText → sendText. jsdom has no
      // IndexedDB, so the outbox gate blocks the admission before any POST;
      // the prepared attempt's retained payload — recorded before that gate —
      // is the text the row handed to resendText.
      fireEvent.click(r.querySelector('button[aria-label="Retry"]') as HTMLButtonElement);
      await waitFor(() => expect(sendActionsFor(SID)[0]?.stage).toBe("blocked"));
      const attempts = sendActionsFor(SID);
      expect(attempts).toHaveLength(1);
      // The path the payload was read on: blocked by the absent storage, not
      // admitted (an admitted attempt is finished and retains nothing).
      expect(attempts[0].reason).toBe("storage-unavailable");
      const payload = JSON.parse(JSON.stringify(attempts[0].payload));
      expect(payload.text).toBe(AUTHORED);
      expect(payload.tapText).toBe(AUTHORED);
      expect(payload.attachments).toEqual([]);
      expect(JSON.stringify(payload)).not.toContain(NUDGE);
    } finally {
      // Both are module singletons: drop the retained attempt and the armed
      // storage-failure state so no later test in this file inherits them.
      __resetSendActionStatusForTests();
      __resetOutboxForTests();
    }
  });
});
