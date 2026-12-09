// Pure text-extraction helpers for the per-message Copy button and the Retry
// action (both reach them through chat/createMessageActions) and for the
// navigator's dot label (chat/createNavigator). Kept in a leaf module with no
// store/component imports so unit tests can import them without pulling in the
// Solid runtime — same leaf-module rationale as toolLabel.ts.
//
// Two helpers serve every row that is NOT a user row:
//   - msgTextOnly          text parts only, NO thinking — the tap-Copy payload
//                          and the Retry payload
//   - msgTextWithThinking  text parts + reasoning, each contiguous reasoning
//                          run wrapped in a single <think>…</think> — the
//                          hold / right-click Copy payload
// Retry never includes thinking: it re-sends as a user prompt. For a message
// with no reasoning parts msgTextOnly is byte-identical to the old
// text+reasoning join.
//
// On a USER row all three actions read the AUTHORED projection instead — see
// the authored-projection section at the bottom of this file.

// The slice of a message we read. Mirrors the shape ChatView's old msgText took,
// decoupled from the full MessageView type so this leaf stays independent.
interface MessageLike {
  partOrder: string[];
  // Parts arrive raw from the aggregator with arbitrary extra fields, so index
  // loosely (same `any` typing the old msgText used).
  parts: Record<string, any>;
}

// Concatenate ONLY the message's text parts (NO reasoning/thinking), in
// partOrder, joined with "\n". For a message with no reasoning parts the output
// is byte-identical to the legacy text+reasoning join — this is what tap-Copy
// and Retry use on every non-user row (a user row reads msgTextAuthored).
export function msgTextOnly(m: MessageLike): string {
  return (m.partOrder || [])
    .map((pid) => m.parts?.[pid])
    .filter((p) => p && p.type === "text")
    .map((p) => p.text || "")
    .join("\n")
    .trim();
}

// Concatenate text AND reasoning parts, preserving partOrder, with each
// CONTIGUOUS run of reasoning parts wrapped in a single <think>…</think>. Text
// parts stay unwrapped. A lone reasoning part gets its own wrapper; a run of
// consecutive reasoning parts share one wrapper around the "\n"-joined text.
// Any non-text/non-reasoning part (e.g. a tool-use part) breaks a reasoning run
// and is itself dropped (it carries no copyable text). This is the hold /
// right-click Copy payload on every non-user row.
export function msgTextWithThinking(m: MessageLike): string {
  const out: string[] = [];
  let thinkBuf: string[] = [];
  const flush = () => {
    if (thinkBuf.length) {
      out.push(`<think>${thinkBuf.join("\n")}</think>`);
      thinkBuf = [];
    }
  };
  for (const pid of m.partOrder || []) {
    const p = m.parts?.[pid];
    if (!p) continue;
    if (p.type === "reasoning") {
      thinkBuf.push(p.text || "");
    } else {
      flush();
      if (p.type === "text") out.push(p.text || "");
    }
  }
  flush();
  return out.join("\n").trim();
}

// ── Authored projection (docs/ai/chat-authored-projection.md) ──────────────
// A text part flagged `synthetic: true` on the wire was injected by OpenCode
// (a prompt-input expansion, a reminder, the compaction nudge), not typed by
// the operator. On USER rows the UI shows, copies, re-sends and labels the
// AUTHORED text only. The flag stays in the data: the helpers above are
// byte-unchanged and Inspect, export and fork still read every part.

/** The wording of the marker shown on a user row whose flagged text was its
 *  only content. The ONE place it is spelled, and the record of the operator's
 *  decision (2026-12-09): "Not typed by you", chosen by a weighted rubric,
 *  narrowly over "Added by OpenCode"; "Auto-injected message" was built first
 *  and set aside for its cost at phone width. The row's head still reads "You":
 *  it names the recorded role. The unit tests import this constant and never
 *  repeat the literal; the seed-gated e2e spec
 *  (web/tests/e2e/authored-projection.spec.ts) does not import from src/ — it
 *  asserts that the navigator dot carries the same text as the row's marker. */
export const SYNTHETIC_MARKER_PREFIX = "Not typed by you";

// A text part with a TRUTHY `synthetic` flag — the same read the prose
// landmark already makes in MessageParts.
const isFlaggedText = (p: any): boolean => !!p && p.type === "text" && !!p.synthetic;
const hasProse = (text: unknown): boolean => typeof text === "string" && text.trim() !== "";

// Concatenate the message's AUTHORED text parts (text parts that are not
// flagged), in partOrder, joined with "\n". Byte-equal to msgTextOnly when
// nothing is flagged — this is what all three text actions use on user rows.
export function msgTextAuthored(m: MessageLike): string {
  return (m.partOrder || [])
    .map((pid) => m.parts?.[pid])
    .filter((p) => p && p.type === "text" && !p.synthetic)
    .map((p) => p.text || "")
    .join("\n")
    .trim();
}

// Whether the row has any authored text. Gates the per-row Copy and Retry
// affordances (MessageRow's MsgActions.canCopy / canRetry).
export function hasAuthoredText(m: MessageLike): boolean {
  return msgTextAuthored(m) !== "";
}

// The navigator's label transform (createNavigator turnText: the FIRST text
// part, whitespace-collapsed, trimmed, cut at 140), applied to the first
// UNFLAGGED text part. "" when there is none — the caller owns the fallback.
export function firstAuthoredText(m: MessageLike): string {
  const pid = (m.partOrder || []).find((id) => m.parts?.[id]?.type === "text" && !m.parts[id].synthetic);
  const t = (pid && m.parts[pid]?.text) || "";
  return t.replace(/\s+/g, " ").trim().slice(0, 140);
}

const SYNTHETIC_PREVIEW_MAX = 120;

// `<prefix> · <preview>` when the message carries at least one flagged text
// part, else null. The preview is the first non-blank line across the flagged
// parts in partOrder, whitespace-collapsed and cut at 120 characters with an
// ellipsis; the bare prefix when every flagged text is blank.
export function syntheticLabel(m: MessageLike): string | null {
  const flagged = (m.partOrder || []).map((pid) => m.parts?.[pid]).filter(isFlaggedText);
  if (!flagged.length) return null;
  let preview = "";
  for (const p of flagged) {
    const body: string = p.text;
    if (typeof body !== "string") continue;
    const line = body
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, " ").trim())
      .find((l) => l !== "");
    if (line) {
      preview = line;
      break;
    }
  }
  if (!preview) return SYNTHETIC_MARKER_PREFIX;
  const cut = preview.length > SYNTHETIC_PREVIEW_MAX ? preview.slice(0, SYNTHETIC_PREVIEW_MAX) + "\u2026" : preview;
  return `${SYNTHETIC_MARKER_PREFIX} \u00b7 ${cut}`;
}

// Whether a row shows the marker: it carries at least one flagged text part
// AND nothing else a user can see — no non-text part (a file chip, an
// activity member) and no unflagged text with prose. Ids missing from
// `parts` are skipped, as groupParts does. ONE message-level predicate shared
// by the row render (MessageParts) and the navigator label, so the dot and the
// row always agree.
export function showsSyntheticMarker(m: MessageLike): boolean {
  const parts = (m.partOrder || []).map((pid) => m.parts?.[pid]).filter((p) => !!p);
  if (!parts.some(isFlaggedText)) return false;
  return !parts.some((p) => !isFlaggedText(p) && (p.type !== "text" || hasProse(p.text)));
}
