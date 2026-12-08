// @vitest-environment jsdom
// O5 monitor-first header — the header Usage pill's compact tier
// (web/src/components/HeaderUsage.tsx `compact` prop). In the compact header
// (<= 800 CSS px) the pill shows the donut only, so its accessible name must
// carry what the hidden percentage text used to, and "no data yet" must stay
// distinguishable from a MEASURED 0% — by shape (dashed vs solid ring), never
// by colour. The full tier keeps the plain "Usage" label and the same popover.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "./_matchMedia";

// contextUsage is the single seam the pill reads; keep fmtTok real so the
// token name is checked against the real formatter as well as a literal.
const usageMod = vi.hoisted(() => ({ contextUsage: vi.fn() }));
vi.mock("../../src/usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/usage")>()),
  contextUsage: usageMod.contextUsage,
}));

import HeaderUsage from "../../src/components/HeaderUsage";
import { fmtTok, type ContextUsage } from "../../src/usage";

// contextUsage is a plain function (not a signal), and the pill's memo has no
// other reactive dependency — so the mock must read through a signal for an
// in-test value change to reach the component.
let usageValue: () => ContextUsage | null;
let setUsageValue: (v: ContextUsage | null) => ContextUsage | null;

beforeEach(() => {
  [usageValue, setUsageValue] = createSignal<ContextUsage | null>(null);
  usageMod.contextUsage.mockReset();
  usageMod.contextUsage.mockImplementation(() => usageValue());
  // The popover hosts QuotaPanel (a /vh/quota fetch). Keep jsdom quiet: the
  // fetch is not under test.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, json: async () => ({ providers: [] }) })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(compact?: boolean) {
  const onInspect = vi.fn();
  const utils = render(() => <HeaderUsage sessionId="s1" compact={compact} onInspect={onInspect} />);
  const root = utils.container.firstElementChild as HTMLElement;
  const pill = () => root.querySelector<HTMLButtonElement>("button.usage-pill");
  const menu = () => root.querySelector<HTMLElement>('[role="dialog"][aria-label="Usage"]');
  return { ...utils, root, pill, menu, onInspect };
}

const PCT = { used: 42000, limit: 200000, pct: 21 };
// fmtTok: ≥ 10 000 → no decimal ("12k"), 1 000–9 999 → one decimal ("9.8k").
const TOKENS = { used: 12300, limit: 0, pct: null };
const TOKENS_SMALL = { used: 9800, limit: 0, pct: null };
const ZERO = { used: 500, limit: 200000, pct: 0 };

describe("HeaderUsage — compact tier accessible name", () => {
  it("compact with a percentage: \"Usage <pct>%\"; measured, so no unknown marker", () => {
    setUsageValue(PCT);
    const t = setup(true);
    expect(t.root.hasAttribute("data-compact")).toBe(true);
    expect(t.pill()!.getAttribute("aria-label")).toBe("Usage 21%");
    expect(t.pill()!.hasAttribute("data-usage")).toBe(false);
    // The percentage text is still in the DOM (CSS hides it in compact).
    expect(t.root.querySelector(".usage-pct")!.textContent).toBe("21%");
  });

  it("compact without a context limit: \"Usage <tokens> tokens\"", () => {
    setUsageValue(TOKENS);
    const t = setup(true);
    expect(t.pill()!.getAttribute("aria-label")).toBe("Usage 12k tokens");
    expect(t.pill()!.getAttribute("aria-label")).toBe(`Usage ${fmtTok(12300)} tokens`);
    expect(t.pill()!.hasAttribute("data-usage")).toBe(false);

    setUsageValue(TOKENS_SMALL);
    expect(t.pill()!.getAttribute("aria-label")).toBe("Usage 9.8k tokens");
  });

  it("compact with no usage record: \"Usage: no data yet\" + data-usage=\"unknown\" (dashed ring)", () => {
    setUsageValue(null);
    const t = setup(true);
    expect(t.pill()!.getAttribute("aria-label")).toBe("Usage: no data yet");
    expect(t.pill()!.getAttribute("data-usage")).toBe("unknown");
  });

  it("compact with a MEASURED 0%: \"Usage 0%\" and no unknown marker (solid ring)", () => {
    setUsageValue(ZERO);
    const t = setup(true);
    expect(t.pill()!.getAttribute("aria-label")).toBe("Usage 0%");
    expect(t.pill()!.hasAttribute("data-usage")).toBe(false);
  });

  it("the unknown marker is only ever set in compact", () => {
    setUsageValue(null);
    expect(setup(true).pill()!.getAttribute("data-usage")).toBe("unknown");
    cleanup();
    expect(setup(false).pill()!.hasAttribute("data-usage")).toBe(false);
  });
});

describe("HeaderUsage — full tier unchanged", () => {
  const cases: Array<[string, ContextUsage | null]> = [
    ["a percentage", PCT],
    ["tokens only", TOKENS],
    ["no data", null],
    ["0%", ZERO],
  ];
  it.each(cases)("keeps the plain \"Usage\" name with %s", (_name, value) => {
    setUsageValue(value);
    const t = setup(false);
    expect(t.root.hasAttribute("data-compact")).toBe(false);
    expect(t.pill()!.getAttribute("aria-label")).toBe("Usage");
    expect(t.pill()!.hasAttribute("data-usage")).toBe(false);
  });

  it("and with the prop omitted", () => {
    setUsageValue(PCT);
    const t = setup(undefined);
    expect(t.root.hasAttribute("data-compact")).toBe(false);
    expect(t.pill()!.getAttribute("aria-label")).toBe("Usage");
  });
});

describe("HeaderUsage — popover is the same in both tiers", () => {
  it.each([true, false])("compact=%s: click opens the Usage dialog with the context breakdown", async (compact) => {
    setUsageValue(PCT);
    const t = setup(compact);
    expect(t.menu()).toBeNull();
    fireEvent.click(t.pill()!);
    await Promise.resolve();
    expect(t.menu()).not.toBeNull();
    expect(t.menu()!.textContent).toContain("Context window");
    expect(t.menu()!.textContent).toContain("21%");
    fireEvent.click(t.menu()!.querySelector<HTMLButtonElement>("button.usage-details")!);
    expect(t.onInspect).toHaveBeenCalledTimes(1);
    expect(t.menu()).toBeNull();
  });

  it("compact with no data: the dialog says so", () => {
    setUsageValue(null);
    const t = setup(true);
    fireEvent.click(t.pill()!);
    expect(t.menu()!.textContent).toContain("No usage yet this session.");
  });
});
