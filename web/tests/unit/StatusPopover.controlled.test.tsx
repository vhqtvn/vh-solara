// @vitest-environment jsdom
// O5 monitor-first header — StatusPopover's optional controlled-trigger
// extension (web/src/components/StatusPopover.tsx): omitted props keep today's
// standalone behaviour; `showTrigger={false}` + a controlled `open` is what the
// compact header tier uses (its "Header actions" item opens this same dialog).
// Also pins mcpHealth(): the /mcp memo moved to a lazily created module
// singleton so ONE fetch serves both the popover's dot and the overflow's
// attention dot (web/src/components/HeaderActions.tsx).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "./_matchMedia";
import { backStackDepth, __resetBackStackForTest } from "../../src/lib/backStack";

// /mcp is the only API this test drives: replace `oc.get` with one shared mock
// and keep every other export real (importOriginal), so nothing else in the
// graph notices — and so the mock survives vi.resetModules() below (the
// singleton under test needs a fresh module instance per health case).
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../../src/api", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../src/api")>();
  return { ...orig, oc: { ...orig.oc, get: api.get } };
});
// The panel behind the dialog (its own /mcp, /lsp, /config resources and a
// fetch) is not under test — stand in a marker element.
vi.mock("../../src/components/ServersPanel", () => ({
  default: () => {
    const d = document.createElement("div");
    d.setAttribute("data-testid", "servers-panel");
    return d;
  },
}));

import StatusPopover, { mcpHealth } from "../../src/components/StatusPopover";

/** The back-stack token id in a history state ("tag#seq"), or null. */
const tokenOf = (s: unknown): string | null =>
  s && typeof s === "object" && typeof (s as Record<string, unknown>).vhBack === "string"
    ? ((s as Record<string, unknown>).vhBack as string)
    : null;

let backSpy: ReturnType<typeof vi.spyOn>;

const trigger = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('button[aria-label="Servers"]');
const dialog = (c: HTMLElement) => c.querySelector<HTMLElement>('[role="dialog"][aria-label="Servers"]');

beforeEach(() => {
  localStorage.clear();
  __resetBackStackForTest();
  // Clean base entry: assert "THIS open pushed the token", not leftovers.
  window.history.pushState(null, "");
  // releaseBackSurface consumes via history.back(); jsdom's back() is a
  // not-implemented logging no-op — stub it so the run stays quiet and the
  // consumption becomes assertable.
  backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});
  api.get.mockReset();
});

afterEach(() => {
  cleanup();
  backSpy.mockRestore();
  __resetBackStackForTest();
});

describe("StatusPopover — controlled trigger extension", () => {
  it("default props: the Servers trigger renders and toggles its own popover", async () => {
    const { container } = render(() => <StatusPopover />);
    expect(trigger(container), "trigger rendered by default").not.toBeNull();
    expect(dialog(container)).toBeNull();

    fireEvent.click(trigger(container)!);
    await waitFor(() => expect(dialog(container)).not.toBeNull());
    expect(container.querySelector('[data-testid="servers-panel"]'), "panel mounts in the dialog").not.toBeNull();

    fireEvent.click(trigger(container)!);
    await waitFor(() => expect(dialog(container)).toBeNull());
  });

  it("showTrigger={false}: no trigger; the popover opens only through the controlled props", async () => {
    const [open, setOpen] = createSignal(false);
    const { container } = render(() => <StatusPopover open={open} setOpen={setOpen} showTrigger={false} />);
    expect(trigger(container)).toBeNull();
    expect(dialog(container)).toBeNull();

    setOpen(true);
    await waitFor(() => expect(dialog(container)).not.toBeNull());
    expect(container.querySelector('[data-testid="servers-panel"]')).not.toBeNull();

    setOpen(false);
    await waitFor(() => expect(dialog(container)).toBeNull());
  });

  it("controlled: the trigger toggles THROUGH the owner's setter and reflects the owner's signal", async () => {
    const [open, setOpen] = createSignal(false);
    const setSpy = vi.fn((v: boolean) => setOpen(v));
    const { container } = render(() => <StatusPopover open={open} setOpen={setSpy} />);
    expect(trigger(container), "trigger shown unless showTrigger is false").not.toBeNull();

    fireEvent.click(trigger(container)!);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy).toHaveBeenLastCalledWith(true);
    await waitFor(() => expect(dialog(container)).not.toBeNull());

    fireEvent.click(trigger(container)!);
    expect(setSpy).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(dialog(container)).toBeNull());
  });

  it("a controlled open still binds the status# back token and releases it on close", async () => {
    const [open, setOpen] = createSignal(false);
    const { container } = render(() => <StatusPopover open={open} setOpen={setOpen} showTrigger={false} />);
    expect(backStackDepth(), "closed popover pushes no token").toBe(0);

    setOpen(true);
    await waitFor(() => expect(backStackDepth()).toBe(1));
    expect(tokenOf(window.history.state)).toMatch(/^status#\d+$/);

    // Owner closes: the bind releases the entry — consumed with exactly ONE
    // history.back().
    setOpen(false);
    await waitFor(() => expect(dialog(container)).toBeNull());
    await waitFor(() => expect(backStackDepth()).toBe(0));
    await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
  });

  it("an outside click that OPENS the popover does not close it again in the same dispatch", async () => {
    // Regression (caught by main-head-budget.spec.ts): the compact tier's
    // "Servers" overflow item sits OUTSIDE this component and opens the
    // popover from its click handler. Solid runs delegated handlers from one
    // document listener registered on the first click, while `use:dismiss`
    // registers its own document listener on the tick after mount — so the
    // opener's handler runs first and an always-mounted dismiss listener then
    // sees the very same click as an outside click on an OPEN popover. Click
    // once up front so Solid's listener is the earlier one, like a real page.
    const arm = render(() => <button data-arm>arm</button>);
    fireEvent.click(arm.container.querySelector("button")!);

    const [open, setOpen] = createSignal(false);
    const { container } = render(() => (
      <div>
        <button data-opener onClick={() => setOpen(true)}>
          open Servers
        </button>
        <StatusPopover open={open} setOpen={setOpen} showTrigger={false} />
      </div>
    ));
    // Every dismiss listener that exists at all is armed by now.
    await new Promise((r) => setTimeout(r, 5));

    fireEvent.click(container.querySelector("[data-opener]")!);
    expect(open()).toBe(true);
    expect(dialog(container), "still open right after the click that opened it").not.toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    expect(dialog(container), "still open after the listeners armed").not.toBeNull();

    // A LATER outside click still dismisses it.
    fireEvent.click(arm.container.querySelector("button")!);
    await waitFor(() => expect(dialog(container)).toBeNull());
    expect(open()).toBe(false);
  });
});

describe("mcpHealth() — one /mcp fetch, shared", () => {
  // The singleton memoizes once loaded, so each health case needs a fresh
  // module instance (vi.resetModules + dynamic import). The ../api mock above
  // is hoisted and survives the reset.
  async function fresh() {
    vi.resetModules();
    return import("../../src/components/StatusPopover");
  }

  it("is \"none\" while /mcp has not answered, and with no servers", async () => {
    const a = await fresh();
    api.get.mockReturnValue(new Promise(() => {})); // never resolves
    expect(a.mcpHealth()).toBe("none");

    const b = await fresh();
    api.get.mockResolvedValue({});
    expect(b.mcpHealth()).toBe("none");
    await new Promise((r) => setTimeout(r, 0));
    expect(b.mcpHealth()).toBe("none");
  });

  it("is \"ok\" when every server is connected and \"warn\" when one is not", async () => {
    const ok = await fresh();
    api.get.mockResolvedValue({ a: { status: "connected" }, b: { status: "connected" } });
    ok.mcpHealth();
    await waitFor(() => expect(ok.mcpHealth()).toBe("ok"));

    const warn = await fresh();
    api.get.mockResolvedValue({ a: { status: "connected" }, b: { status: "error" } });
    warn.mcpHealth();
    await waitFor(() => expect(warn.mcpHealth()).toBe("warn"));

    // A server with no status at all does not raise the warning (the
    // pre-existing dot predicate only warns on a truthy non-"connected"
    // status).
    const noStatus = await fresh();
    api.get.mockResolvedValue({ a: {} });
    noStatus.mcpHealth();
    await waitFor(() => expect(noStatus.mcpHealth()).toBe("ok"));
  });

  it("serves the popover's dot AND the exported accessor from ONE /mcp fetch", async () => {
    const mod = await fresh();
    api.get.mockResolvedValue({ a: { status: "connected" }, b: { status: "failed" } });
    const FreshPopover = mod.default;
    const { container } = render(() => <FreshPopover />);
    expect(mod.mcpHealth(), "unresolved → none").toBe("none");
    expect(container.querySelector(".status-dot.none"), "dot starts at none").not.toBeNull();

    await waitFor(() => expect(mod.mcpHealth()).toBe("warn"));
    await waitFor(() => expect(container.querySelector(".status-dot.warn")).not.toBeNull());
    expect(container.querySelector(".status-dot.none")).toBeNull();
    expect(container.querySelector(".status-dot.ok")).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith("/mcp");

    // The statically imported instance (same module graph as the app's) is a
    // different instance after the reset — the exported accessor is live.
    expect(typeof mcpHealth).toBe("function");
  });
});
