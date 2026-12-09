import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { demoDir, projectUrl } from "./util";

// Authored projection — what the unit lane cannot observe
// (docs/ai/chat-authored-projection.md). The unit tests mount ChatView in
// jsdom, which has no layout engine: they pin WHICH text renders, not how it
// clips, and their navigator runs against shadowed geometry. This spec reads
// the real build in a real browser:
//   - 390×844 touch: the marker is ONE line high and ellipsizes; the mixed
//     user row keeps its authored text and its file chip; the marker row
//     offers no Retry and no Copy button; the flagged expansion is nowhere
//     in the transcript.
//   - desktop: the navigator dot of the marker turn carries the marker text
//     (its accessible name, its hover preview, and a real click that brings
//     the row into the viewport).
//
// Every assertion is driven through Playwright locators with real input
// (touch tap, pointer hover and click) — nothing calls a handler or
// el.click().
//
// SEED-GATED. The `synthuser` session exists only on a fixtureserver booted
// with VH_FIXTURE_SYNTHETIC_USER=1 (docs/ai/chat-authored-projection.md →
// "Boot recipe"). The default lane boots without it, so this spec SKIPS with
// the reason below on any fixture that does not serve the seed — the same
// shape as the `stephier` cells in main-head-budget.spec.ts — instead of
// waiting 20 s or passing silently. The seed is read from the server (GET
// /oc/session), not from this process's environment: the flag belongs to the
// fixtureserver process, which is usually not the one running Playwright.
//
// CHROMIUM ONLY, without a config change: playwright.config.ts's Firefox
// projects are testMatch-scoped to named files, so this file matches the
// chromium project alone. The explicit skip below keeps that true even if a
// Firefox project later matches every file.

const SEED = "synthuser";
// The two user rows of the seed (pkg/fixtures/opencode.go,
// buildSyntheticUserMessages): a MIXED row (authored text, a file part, a
// flagged expansion) and an INJECTED-ONLY row (the compaction "continue"
// nudge), each followed by a settled assistant answer.
const MIXED_MID = "syu1";
const MARKER_MID = "syu2";
// Fixture facts. The marker wording itself is NOT spelled here: it lives in
// one constant (web/src/lib/msgText.ts) that the unit tests import, and e2e
// specs do not import from src/. This spec asserts the marker's PREVIEW and
// that the dot carries the same text as the row.
const AUTHORED = "Summarize the open risks in the lexer and check them against the attached notes.";
const NUDGE = "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.";
const EXPANSION = "Plan mode has ended";

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:8099";

// Session ids the fixtureserver serves for the demo directory: GET /oc/session,
// scoped by the x-opencode-directory header the SPA stamps on every request
// (the main-head-budget.spec.ts `servedSessionIds` pattern).
async function servedSessionIds(request: APIRequestContext): Promise<Set<string>> {
  const res = await request.get("/oc/session", { headers: { "x-opencode-directory": demoDir } });
  if (!res.ok()) throw new Error(`GET /oc/session -> ${res.status()}`);
  const j = await res.json();
  const arr: Array<{ id?: string }> = Array.isArray(j) ? j : Array.isArray(j.sessions) ? j.sessions : [];
  return new Set(arr.map((s) => s.id ?? "").filter(Boolean));
}

// Skip loudly unless this run can exercise the spec. Never a 20 s wait, never
// a silent pass.
async function requireSeed(request: APIRequestContext): Promise<void> {
  test.skip(test.info().project.name !== "chromium", "authored projection is pinned on the chromium project only");
  const served = await servedSessionIds(request);
  test.skip(
    !served.has(SEED),
    `the fixture does not serve the "${SEED}" seed (boot it with VH_FIXTURE_SYNTHETIC_USER=1 to run this spec)`,
  );
}

// Offsets of a row relative to the scroll container's top edge.
const rowInScroll = (page: Page, mid: string) =>
  page.evaluate((id) => {
    const scroll = document.querySelector(".chat-scroll");
    const row = scroll?.querySelector(`:scope .msg[data-mid="${id}"]`);
    if (!scroll || !row) return null;
    const r = row.getBoundingClientRect();
    const c = scroll.getBoundingClientRect();
    return { top: r.top - c.top, bottom: r.bottom - c.top, height: r.height, viewport: c.height };
  }, mid);

// The phone posture is scoped to this describe on purpose. The `browser`
// fixture merges a test's context options into browser.newContext(), and the
// desktop test below needs a fine pointer.
test.describe("390×844 touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

  test("the marker is one ellipsized line; the mixed row keeps its text and chip; no Retry, no Copy", async ({
    page,
    request,
  }) => {
    await requireSeed(request);
    await page.goto(projectUrl(`/?session=${SEED}`));
    const markerRow = page.locator(`.chat-content > .msg[data-mid="${MARKER_MID}"]`);
    const mixedRow = page.locator(`.chat-content > .msg[data-mid="${MIXED_MID}"]`);
    const marker = markerRow.locator("[data-synthetic-marker]");
    await expect(markerRow).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".chat-content.ready")).toBeVisible({ timeout: 10_000 });

    // ── exactly one marker, and only on the marker row ───────────────────────
    await expect(marker).toHaveCount(1);
    await expect(page.locator("[data-synthetic-marker]")).toHaveCount(1);

    // Real touch input: a tap on the marker changes nothing. It is inert text —
    // no handler opens an inspect panel, no second marker, no action appears.
    await marker.tap();
    await expect(marker).toHaveCount(1);
    await expect(markerRow.locator(".msg-inspect")).toHaveCount(0);

    // The marker carries the flagged text as its clipped PREVIEW: the fixture's
    // compaction nudge (under the 120-character cut, so it arrives whole).
    const markerText = ((await marker.textContent()) ?? "").trim();
    expect(markerText).toContain(NUDGE);
    expect(markerText).not.toContain(EXPANSION);

    // ── one line, clipped with an ellipsis ────────────────────────────────────
    const box = await marker.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        height: el.getBoundingClientRect().height,
        lineHeight: parseFloat(cs.lineHeight),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        whiteSpace: cs.whiteSpace,
        overflow: cs.overflow,
        textOverflow: cs.textOverflow,
      };
    });
    // A non-numeric line-height ("normal") would make the ratio vacuous.
    expect(Number.isFinite(box.lineHeight), `computed line-height is a length, got ${box.lineHeight}`).toBe(true);
    expect(box.height).toBeGreaterThan(0);
    expect(box.height).toBeLessThanOrEqual(box.lineHeight * 1.2);
    // It ellipsizes: the text is wider than the box it is clipped to.
    expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
    expect(box).toMatchObject({ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" });
    // The measured geometry, for the report (a receipt, not an assertion).
    test.info().annotations.push({ type: "measure", description: JSON.stringify(box) });

    // ── the mixed user row: authored text and the file chip, nothing else ─────
    await expect(mixedRow.locator(".msg-parts .md")).toHaveCount(1);
    await expect(mixedRow.locator(".msg-parts .md")).toHaveText(AUTHORED);
    await expect(mixedRow.locator('.msg-parts [class*="file-chip"]')).toContainText("notes.txt");
    await expect(mixedRow).not.toContainText(EXPANSION);
    // The flagged expansion is nowhere in the transcript.
    await expect(page.locator(".chat-content")).not.toContainText(EXPANSION);

    // ── the actions ───────────────────────────────────────────────────────────
    // The marker row has no authored text, so it offers neither button: no
    // Copy under any label, no Retry. Inspect and Fork stay.
    await expect(markerRow.locator("button.msg-copy")).toHaveCount(0);
    await expect(markerRow.getByRole("button", { name: /^Copy/ })).toHaveCount(0);
    await expect(markerRow.getByRole("button", { name: "Retry" })).toHaveCount(0);
    await expect(markerRow.getByRole("button", { name: "Inspect" })).toHaveCount(1);
    await expect(markerRow.getByRole("button", { name: "Fork" })).toHaveCount(1);
    // Contrast — the mixed row has authored text and keeps both, and its Copy
    // label does not promise reasoning.
    await expect(mixedRow.getByRole("button", { name: "Copy message", exact: true })).toHaveCount(1);
    await expect(mixedRow.getByRole("button", { name: "Retry" })).toHaveCount(1);
  });
});

test("desktop: the navigator dot of the marker turn carries the marker text", async ({ browser, request }) => {
  await requireSeed(request);
  // A SHORT desktop viewport (>= 721 px wide, so the navigator renders) with
  // the session open: the transcript is taller than the scroll viewport, so a
  // jump is observable. hasTouch / isMobile are set explicitly: under touch
  // emulation the pointer is coarse, which hides the navigator
  // (`@media (pointer: coarse) { .chat-nav { display: none; } }`).
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 760, height: 320 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
  });
  const page = await context.newPage();
  try {
    await page.goto(projectUrl(`/?session=${SEED}`));
    const markerRow = page.locator(`.chat-content > .msg[data-mid="${MARKER_MID}"]`);
    await expect(markerRow).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".chat-content.ready")).toBeVisible({ timeout: 10_000 });

    const nav = page.locator(".chat-nav");
    await expect(nav).toBeVisible();
    // One dot per user turn: the dot COUNT is the role filter's, never the
    // projection's.
    await expect(nav.locator(".chat-nav-dot")).toHaveCount(2);

    // The row's marker text, read from the row — the dot must carry the same.
    const markerText = ((await markerRow.locator("[data-synthetic-marker]").textContent()) ?? "").trim();
    expect(markerText).toContain(NUDGE);
    // The other turn's dot is labelled with its first AUTHORED text.
    const mixedDot = nav.getByRole("button", { name: AUTHORED, exact: true });
    const markerDot = nav.getByRole("button", { name: markerText, exact: true });
    await expect(mixedDot).toHaveCount(1);
    await expect(markerDot).toHaveCount(1);

    // Real pointer input: hovering the dot shows its preview bubble with the
    // same text.
    await markerDot.hover();
    await expect(page.locator(".chat-nav-bubble")).toHaveText(markerText);

    // Park the viewport on the FIRST turn with a real click, so the marker row
    // is below the fold …
    await mixedDot.click();
    await expect
      .poll(async () => {
        const r = await rowInScroll(page, MARKER_MID);
        return r ? r.top >= r.viewport : false;
      })
      // … the precondition of the jump below: the row starts out of view.
      .toBe(true);
    const before = await rowInScroll(page, MARKER_MID);

    // … then a real click on the marker dot brings the marker row into the
    // scroll viewport.
    await markerDot.click();
    await expect
      .poll(async () => {
        const r = await rowInScroll(page, MARKER_MID);
        return r ? r.top >= -1 && r.bottom <= r.viewport + 1 : false;
      })
      .toBe(true);
    const after = await rowInScroll(page, MARKER_MID);
    test.info().annotations.push({ type: "measure", description: JSON.stringify({ before, after }) });
  } finally {
    await context.close();
  }
});
