// @vitest-environment jsdom
//
// Authored projection — the Copy / hold-Copy / Retry payloads of
// createMessageActions (docs/ai/chat-authored-projection.md).
//
// The contract under test:
//   - on a USER row all three text actions read the AUTHORED text only: a text
//     part flagged `synthetic: true` on the wire was injected by OpenCode and
//     is never copied or re-sent;
//   - a user row with NO authored text (the marker row) issues no clipboard
//     write at all — the legacy call would have written "" over the clipboard;
//   - every other role, including an absent one, keeps the legacy payloads
//     byte-for-byte (the projection is user-row scoped and the role read is
//     strict);
//   - Inspect still prints every part, flag included.
//
// Factory pattern from createMessageActionsFork.test.ts. The marker wording is
// not asserted here and never spelled out (it lives in msgText).
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createMessageActions } from "../../src/components/chat/createMessageActions";

const SID = "s-authored";
const AUTHORED = "Summarize the open risks.";
const INJECTED = "Plan mode has ended: the next run is a build run.";
type Resend = (text: string, sessionId: string) => Promise<boolean>;

function msg(info: Record<string, any>, parts: any[]): any {
  return {
    id: "m1",
    info: { id: "m1", sessionID: SID, ...info },
    partOrder: parts.map((p) => p.id),
    parts: Object.fromEntries(parts.map((p) => [p.id, p])),
  };
}
const text = (id: string, body: string, extra: Record<string, any> = {}) => ({ id, type: "text", text: body, ...extra });
const flagged = (id: string, body: string) => text(id, body, { synthetic: true });

const MIXED = [text("p0", AUTHORED), { id: "p1", type: "file", mime: "text/plain", filename: "notes.txt" }, flagged("p2", INJECTED)];
const INJECTED_ONLY = [flagged("p0", INJECTED)];

let writes: string[];
let resendText: Mock<Resend>;
let actions: ReturnType<typeof createMessageActions>;

beforeEach(() => {
  writes = [];
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: (t: string) => {
        writes.push(t);
        return Promise.resolve();
      },
    },
    configurable: true,
    writable: true,
  });
  resendText = vi.fn<Resend>(async () => true);
  actions = createMessageActions({ sessionId: () => SID, resendText });
});

describe("createMessageActions — authored text on user rows", () => {
  it("tap Copy writes the authored text only (the flagged expansion stays out)", () => {
    actions.copyMessage(msg({ role: "user" }, MIXED));
    expect(writes).toEqual([AUTHORED]);
  });

  it("hold / right-click Copy writes the authored text only", () => {
    actions.copyMessageWithThinking(msg({ role: "user" }, MIXED));
    expect(writes).toEqual([AUTHORED]);
  });

  it("Retry re-sends the authored text only, to the row's session", () => {
    actions.retry(msg({ role: "user" }, MIXED));
    expect(resendText).toHaveBeenCalledTimes(1);
    expect(resendText).toHaveBeenCalledWith(AUTHORED, SID);
  });

  it("a row with no authored text (the marker row) issues NO clipboard write on either Copy path", () => {
    actions.copyMessage(msg({ role: "user" }, INJECTED_ONLY));
    actions.copyMessageWithThinking(msg({ role: "user" }, INJECTED_ONLY));
    expect(writes).toEqual([]);
  });

  it("Retry on a row with no authored text never re-sends the flagged text", () => {
    actions.retry(msg({ role: "user" }, INJECTED_ONLY));
    expect(resendText).toHaveBeenCalledTimes(1);
    expect(resendText).toHaveBeenCalledWith("", SID);
  });

  it("`synthetic: false` is authored", () => {
    actions.copyMessage(msg({ role: "user" }, [text("p0", "typed", { synthetic: false }), flagged("p1", INJECTED)]));
    expect(writes).toEqual(["typed"]);
  });

  it("an unflagged user row copies and re-sends exactly the legacy text", () => {
    const m = msg({ role: "user" }, [text("p0", "first"), text("p1", "second")]);
    actions.copyMessage(m);
    actions.copyMessageWithThinking(m);
    actions.retry(m);
    expect(writes).toEqual(["first\nsecond", "first\nsecond"]);
    expect(resendText).toHaveBeenCalledWith("first\nsecond", SID);
  });
});

describe("createMessageActions — every other role keeps the legacy payloads", () => {
  it("an assistant row carrying a flagged text part still copies and re-sends every text part", () => {
    // No assistant-side writer sets the flag at opencode v1.18.14; this pins
    // that the projection is scoped to user rows and does not leak.
    const m = msg({ role: "assistant" }, [text("p0", AUTHORED), flagged("p1", INJECTED)]);
    actions.copyMessage(m);
    actions.copyMessageWithThinking(m);
    actions.retry(m);
    expect(writes).toEqual([`${AUTHORED}\n${INJECTED}`, `${AUTHORED}\n${INJECTED}`]);
    expect(resendText).toHaveBeenCalledWith(`${AUTHORED}\n${INJECTED}`, SID);
  });

  it("an assistant row with no text still issues the legacy empty write", () => {
    actions.copyMessage(msg({ role: "assistant" }, [{ id: "p0", type: "reasoning", text: "thinking" }]));
    expect(writes).toEqual([""]);
  });

  it("a message whose role is absent takes the legacy payloads (the role read is strict)", () => {
    const m = msg({}, INJECTED_ONLY);
    actions.copyMessage(m);
    actions.retry(m);
    expect(writes).toEqual([INJECTED]);
    expect(resendText).toHaveBeenCalledWith(INJECTED, SID);
  });
});

describe("createMessageActions — Inspect is unchanged", () => {
  it("prints every part in partOrder, the flagged one with its flag", () => {
    const m = msg({ role: "user" }, MIXED);
    const out = JSON.parse(actions.inspectText(m));
    expect(out.summary.role).toBe("user");
    expect(out.parts).toEqual(MIXED);
    expect(actions.inspectText(m)).toContain('"synthetic": true');
  });
});
