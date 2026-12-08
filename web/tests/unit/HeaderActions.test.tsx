// @vitest-environment jsdom
// O5 monitor-first header — the compact tier's "Header actions" overflow
// (web/src/components/HeaderActions.tsx): item set, one-callback-per-item with
// close-before-callback, the captured-path lifecycle across every dismissal
// route (pointer, keyboard, item, outside click, Escape, browser back),
// attention dot + accessible name, aria-expanded, the headactions# back
// token (the wiring pattern of backnavPopovers.test.tsx:88), and the
// closed-menu no-op of the dismiss path (an Escape with the menu closed does
// nothing at all — no focus steal, no back traffic).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "./_matchMedia";
import { backStackDepth, __resetBackStackForTest } from "../../src/lib/backStack";

// The component reads two live facts: the path-like selection (code/frame)
// and the shared MCP health (StatusPopover's module singleton). Both sit at
// the end of heavy module graphs (the code viewer, /mcp) — mock the two
// accessors at exactly the boundary the component uses.
const frame = vi.hoisted(() => ({ pathSelection: vi.fn((): string | null => null) }));
const status = vi.hoisted(() => ({ mcpHealth: vi.fn((): "none" | "warn" | "ok" => "ok") }));
vi.mock("../../src/code/frame", () => ({ pathSelection: frame.pathSelection }));
vi.mock("../../src/components/StatusPopover", () => ({ mcpHealth: status.mcpHealth }));

import HeaderActions from "../../src/components/HeaderActions";

type Props = Parameters<typeof HeaderActions>[0];
type Calls = Record<
  "onOpenPath" | "onToggleCode" | "onToggleTerminal" | "onServers" | "onProcesses" | "onSettings" | "onAdmin",
  ReturnType<typeof vi.fn>
>;

/** The back-stack token id in a history state ("tag#seq"), or null. */
const tokenOf = (s: unknown): string | null =>
  s && typeof s === "object" && typeof (s as Record<string, unknown>).vhBack === "string"
    ? ((s as Record<string, unknown>).vhBack as string)
    : null;

let backSpy: ReturnType<typeof vi.spyOn>;

function setup(over: Partial<Props> = {}) {
  const calls = {
    onOpenPath: vi.fn(),
    onToggleCode: vi.fn(),
    onToggleTerminal: vi.fn(),
    onServers: vi.fn(),
    onProcesses: vi.fn(),
    onSettings: vi.fn(),
    onAdmin: vi.fn(),
  };
  const [codeShowing, setCodeShowing] = createSignal(false);
  const [termOpen, setTermOpen] = createSignal(true);
  const [managed, setManaged] = createSignal(false);
  const [managedWarn, setManagedWarn] = createSignal(false);
  const utils = render(() => (
    <HeaderActions
      {...calls}
      codeShowing={codeShowing}
      termOpen={termOpen}
      managed={managed}
      managedWarn={managedWarn}
      {...over}
    />
  ));
  const c = utils.container;
  const trigger = () => c.querySelector<HTMLButtonElement>('button[aria-label^="Header actions"]');
  const dialog = () => c.querySelector<HTMLElement>('[role="dialog"][aria-label="Header actions"]');
  const items = () => Array.from(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? []);
  const labels = () => items().map((b) => b.getAttribute("aria-label"));
  const item = (name: string) => items().find((b) => b.getAttribute("aria-label") === name);
  /** A keyboard-style activation of the trigger (click with detail 0). */
  const open = () => fireEvent.click(trigger()!);
  /** A pointer-style press: pointerdown (snapshot) then a pointer click. */
  const press = () => {
    fireEvent.pointerDown(trigger()!);
    fireEvent.click(trigger()!, { detail: 1 });
  };
  const opened = async () => {
    await waitFor(() => expect(dialog()).not.toBeNull());
  };
  const closed = async () => {
    await waitFor(() => expect(dialog()).toBeNull());
  };
  /** The root's dismiss listeners (outside click, Escape) are armed on the
   * tick AFTER mount (lib/a11y.ts `dismiss`) — yield one before relying on
   * them, since Solid renders the open state synchronously. */
  const armed = () => new Promise<void>((r) => setTimeout(r, 0));
    return {
      calls, setCodeShowing, setTermOpen, setManaged, setManagedWarn, ...utils,
      trigger, dialog, items, labels, item, open, press, opened, closed, armed,
    };
}

/** A real browser back, as the back-stack arbiter sees it: history has moved
 * onto the (non-token) base entry when the popstate event arrives. */
function browserBack() {
  window.history.replaceState(null, "");
  window.dispatchEvent(new PopStateEvent("popstate"));
}

beforeEach(() => {
  localStorage.clear();
  __resetBackStackForTest();
  // Clean base entry: assert "THIS open pushed the token", not leftovers.
  window.history.pushState(null, "");
  backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});
  frame.pathSelection.mockReset();
  frame.pathSelection.mockReturnValue(null);
  status.mcpHealth.mockReset();
  status.mcpHealth.mockReturnValue("ok");
});

afterEach(() => {
  cleanup();
  backSpy.mockRestore();
  __resetBackStackForTest();
});

const BASE_ITEMS = ["Code", "Terminal", "Servers", "Settings", "Server administration"];

describe("HeaderActions — trigger and item set", () => {
  it("closed by default: names the menu, advertises the dialog, aria-expanded=false; no dialog, no back token", () => {
    const t = setup();
    expect(t.trigger()).not.toBeNull();
    expect(t.trigger()!.getAttribute("aria-label")).toBe("Header actions");
    expect(t.trigger()!.getAttribute("aria-haspopup")).toBe("dialog");
    expect(t.trigger()!.getAttribute("aria-expanded")).toBe("false");
    expect(t.trigger()!.querySelector("svg.icon"), "carries the more glyph").not.toBeNull();
    expect(t.dialog()).toBeNull();
    expect(backStackDepth()).toBe(0);
  });

  it("without managed(): the five always-shown items, in order, mirroring the toggle states", async () => {
    const t = setup();
    t.open();
    await t.opened();
    expect(t.trigger()!.getAttribute("aria-expanded")).toBe("true");
    expect(t.labels()).toEqual(BASE_ITEMS);
    expect(t.item("Code")!.getAttribute("aria-pressed")).toBe("false");
    expect(t.item("Code")!.classList.contains("on")).toBe(false);
    expect(t.item("Terminal")!.getAttribute("aria-pressed")).toBe("true");
    expect(t.item("Terminal")!.classList.contains("on")).toBe(true);
    for (const name of ["Servers", "Settings", "Server administration"]) {
      expect(t.item(name)!.hasAttribute("aria-pressed")).toBe(false);
    }
    // The state is live.
    t.setCodeShowing(true);
    await waitFor(() => expect(t.item("Code")!.getAttribute("aria-pressed")).toBe("true"));
    expect(backStackDepth(), "an open menu pushes its back token").toBe(1);
  });

  it("with managed(): \"Project processes\" sits between Servers and Settings; warn adds the class and spells it out", async () => {
    const t = setup({ managed: () => true });
    t.open();
    await t.opened();
    expect(t.labels()).toEqual(["Code", "Terminal", "Servers", "Project processes", "Settings", "Server administration"]);
    expect(t.item("Project processes")!.classList.contains("warn")).toBe(false);

    t.setManagedWarn(true);
    await waitFor(() => expect(t.item("Project processes — needs review")).not.toBeNull());
    expect(t.item("Project processes — needs review")!.classList.contains("warn")).toBe(true);
    expect(t.item("Project processes"), "the plain item is gone").toBeUndefined();
  });

  it("each item calls only its own callback and closes the menu", async () => {
    const t = setup({ managed: () => true });
    const table: Array<[string, keyof Calls]> = [
      ["Code", "onToggleCode"],
      ["Terminal", "onToggleTerminal"],
      ["Servers", "onServers"],
      ["Project processes", "onProcesses"],
      ["Settings", "onSettings"],
      ["Server administration", "onAdmin"],
    ];
    for (const [label, cb] of table) {
      for (const fn of Object.values(t.calls)) fn.mockClear();
      t.open();
      await t.opened();
      fireEvent.click(t.item(label)!);
      await t.closed();
      for (const [name, fn] of Object.entries(t.calls)) {
        expect(fn, `${label} → ${name}`).toHaveBeenCalledTimes(name === cb ? 1 : 0);
      }
    }
    expect(t.calls.onOpenPath, "no captured path → never called").not.toHaveBeenCalled();
  });

  it("the trigger toggles the menu closed; a click inside the open menu does not dismiss it", async () => {
    const t = setup();
    t.open();
    await t.opened();
    fireEvent.click(t.dialog()!);
    expect(t.dialog()).not.toBeNull();
    t.open();
    await t.closed();
    expect(t.trigger()!.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("HeaderActions — captured path lifecycle", () => {
  const PATH_ITEM = "Open captured path: App.tsx";

  it("pointer: the pointerdown snapshot survives the selection collapsing before click; the item is first, calls onOpenPath(path), and no stale item survives a reopen", async () => {
    const t = setup();
    frame.pathSelection.mockReturnValue("web/src/App.tsx");
    fireEvent.pointerDown(t.trigger()!);
    frame.pathSelection.mockReturnValue(null); // the tap collapsed it
    fireEvent.click(t.trigger()!, { detail: 1 });
    await t.opened();
    expect(t.labels()).toEqual([PATH_ITEM, ...BASE_ITEMS]);

    fireEvent.click(t.item(PATH_ITEM)!);
    expect(t.calls.onOpenPath).toHaveBeenCalledTimes(1);
    expect(t.calls.onOpenPath).toHaveBeenCalledWith("web/src/App.tsx");
    await t.closed();

    frame.pathSelection.mockReturnValue(null);
    t.open();
    await t.opened();
    expect(t.labels()).toEqual(BASE_ITEMS);
    expect(t.dialog()!.textContent).not.toContain("Open captured path");
  });

  it("keyboard: a click with detail 0 (Enter / Space) reads the live selection; basename handles both separators", async () => {
    const t = setup();
    frame.pathSelection.mockReturnValue("/srv/pkg/main.go");
    t.open();
    await t.opened();
    expect(t.labels()[0]).toBe("Open captured path: main.go");
    t.open();
    await t.closed();

    frame.pathSelection.mockReturnValue("C:\\work\\a.ts");
    t.open();
    await t.opened();
    expect(t.labels()[0]).toBe("Open captured path: a.ts");
    t.open();
    await t.closed();
  });

  it("no path-like selection → no path item at all", async () => {
    const t = setup();
    t.press();
    await t.opened();
    expect(t.labels()).toEqual(BASE_ITEMS);
  });

  it("is cleared by outside click, Escape and browser back", async () => {
    for (const route of ["outside", "escape", "back"] as const) {
      cleanup();
      __resetBackStackForTest();
      const t = setup();
      frame.pathSelection.mockReturnValue("src/a.ts");
      t.press();
      await t.opened();
      await t.armed();
      expect(t.dialog()!.textContent, `${route}: path item present while open`).toContain("Open captured path: a.ts");

      if (route === "outside") fireEvent.click(document.body);
      else if (route === "escape") fireEvent.keyDown(document, { key: "Escape" });
      else browserBack();
      await t.closed();

      frame.pathSelection.mockReturnValue(null);
      t.open();
      await t.opened();
      expect(t.dialog()!.textContent, `${route}: no stale path item`).not.toContain("Open captured path");
    }
  });
});

describe("HeaderActions — focus and back stack", () => {
  it("Escape closes and refocuses the trigger", async () => {
    const t = setup();
    t.trigger()!.focus();
    t.open();
    await t.opened();
    await t.armed();
    t.item("Settings")!.focus();
    expect(document.activeElement).toBe(t.item("Settings"));

    fireEvent.keyDown(document, { key: "Escape" });
    await t.closed();
    expect(document.activeElement).toBe(t.trigger());
  });

  it("Escape with the menu closed is a no-op: focus stays where it was, and the back stack is untouched", async () => {
    const t = setup();
    await t.armed();
    // Focus is elsewhere on the page (the composer, a field) when the key is
    // pressed: a textarea OUTSIDE the menu's root but inside the render
    // container, so cleanup() removes it with the component.
    const elsewhere = document.createElement("textarea");
    t.container.appendChild(elsewhere);
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);

    fireEvent.keyDown(document, { key: "Escape" });

    // Independent contracts — soft, so ONE run on a violating component
    // reports every one of them instead of stopping at the first.
    //
    // "The close callback did not run" is deliberately NOT asserted through a
    // spy: the component's `close` is module-private, and on an already-closed
    // menu it is `setOpen(false)` on a `false` signal — a pure no-op with no
    // observable effect. A spy at any module boundary (the back-stack binder,
    // the dismiss directive) would count the CALLER's invocation, never the
    // component's, and so could not fail. The clauses below are what a
    // closed-menu Escape can actually be caught doing: moving focus, or
    // touching the back stack.
    expect.soft(document.activeElement, "the closed-menu Escape callback ran — focus jumped to the trigger").toBe(elsewhere);
    expect.soft(backStackDepth(), "a back-stack surface appeared").toBe(0);
    expect.soft(tokenOf(window.history.state), "a back token was pushed").toBeNull();
    expect.soft(backSpy, "history.back() was called").not.toHaveBeenCalled();
    expect(t.dialog()).toBeNull();
    expect(t.trigger()!.getAttribute("aria-expanded")).toBe("false");

    // Control — that document listener IS armed: with the menu open the same
    // key closes it and refocuses the trigger. (A no-op that passed only
    // because the key never reached the component would fail here.)
    t.open();
    await t.opened();
    fireEvent.keyDown(document, { key: "Escape" });
    await t.closed();
    expect(document.activeElement).toBe(t.trigger());
  });

  it("a keyboard item activation returns focus to the trigger before calling back", async () => {
    const t = setup();
    t.open();
    await t.opened();
    t.item("Settings")!.focus();
    fireEvent.click(t.item("Settings")!);
    expect(document.activeElement, "focus moved before the dialog unmounted").toBe(t.trigger());
    expect(t.calls.onSettings).toHaveBeenCalledTimes(1);
    await t.closed();
  });

  it("open pushes a headactions# back token; choosing an item releases it (one history.back)", async () => {
    const t = setup();
    expect(backStackDepth(), "closed menu pushes no token").toBe(0);
    t.open();
    await waitFor(() => expect(backStackDepth()).toBe(1));
    expect(tokenOf(window.history.state)).toMatch(/^headactions#\d+$/);

    fireEvent.click(t.item("Code")!);
    await t.closed();
    await waitFor(() => expect(backStackDepth()).toBe(0));
    await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
  });

  it("browser back closes the menu through the manager (no explicit close call)", async () => {
    const t = setup();
    t.open();
    await waitFor(() => expect(backStackDepth()).toBe(1));
    browserBack();
    await t.closed();
    expect(backStackDepth()).toBe(0);
  });
});

describe("HeaderActions — attention and the captured-path cue", () => {
  it("no dot and the plain name when MCP is healthy and the managed config is fine", () => {
    const t = setup({ managed: () => true });
    expect(t.trigger()!.getAttribute("aria-label")).toBe("Header actions");
    expect(t.trigger()!.querySelector(".status-dot.warn")).toBeNull();
  });

  it("the warn dot + \"Header actions, needs attention\" when an MCP server needs it, or the managed config needs a review", async () => {
    const [health, setHealth] = createSignal<"none" | "warn" | "ok">("ok");
    status.mcpHealth.mockImplementation(() => health());
    const t = setup({ managed: () => true });

    setHealth("warn");
    await waitFor(() => expect(t.trigger()!.getAttribute("aria-label")).toBe("Header actions, needs attention"));
    expect(t.trigger()!.querySelector(".status-dot.warn")).not.toBeNull();

    setHealth("ok");
    await waitFor(() => expect(t.trigger()!.getAttribute("aria-label")).toBe("Header actions"));
    expect(t.trigger()!.querySelector(".status-dot.warn")).toBeNull();

    t.setManagedWarn(true);
    await waitFor(() => expect(t.trigger()!.getAttribute("aria-label")).toBe("Header actions, needs attention"));
    expect(t.trigger()!.querySelector(".status-dot.warn")).not.toBeNull();
  });

  it("mirrors the desktop Code button's has-target cue while a path-like selection exists", async () => {
    const [sel, setSel] = createSignal<string | null>(null);
    frame.pathSelection.mockImplementation(() => sel());
    const t = setup();
    expect(t.trigger()!.classList.contains("has-target")).toBe(false);
    setSel("web/src/App.tsx");
    await waitFor(() => expect(t.trigger()!.classList.contains("has-target")).toBe(true));
    setSel(null);
    await waitFor(() => expect(t.trigger()!.classList.contains("has-target")).toBe(false));
  });
});
