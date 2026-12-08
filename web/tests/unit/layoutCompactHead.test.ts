// @vitest-environment jsdom
// O5 monitor-first header — the compact header tier signal (web/src/layout.ts
// `compactHead`): ONE JS matchMedia("(max-width: 800px)") signal, seeded
// synchronously from the query and flipped by its `change` event. App publishes
// it as data-head-tier, and the DOM tier plus the scoped CSS key off that
// attribute, so this seam is the whole tier mechanism. (jsdom cannot see media
// queries — the very reason the tier is a JS signal — hence a recording stub.)
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEffect, createRoot } from "solid-js";

// layout.ts reads window.matchMedia at MODULE-LOAD time, so the recording stub
// must exist BEFORE the module graph is evaluated (the pattern of
// CodeFrame.zoom.test.tsx:19-31). Each query keeps its own `matches` state and
// its own listener set, like a real MediaQueryList.
const mm = vi.hoisted(() => {
  const state = new Map<string, boolean>();
  const listeners = new Map<string, Set<(e: { matches: boolean }) => void>>();
  const w = globalThis as unknown as { matchMedia?: unknown };
  w.matchMedia = (query: string) => ({
    get matches() {
      return state.get(query) ?? false;
    },
    media: query,
    onchange: null,
    addEventListener: (_: "change", cb: (e: { matches: boolean }) => void) => {
      if (!listeners.has(query)) listeners.set(query, new Set());
      listeners.get(query)!.add(cb);
    },
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
  return {
    set(query: string, matches: boolean) {
      state.set(query, matches);
    },
    fire(query: string, matches: boolean) {
      state.set(query, matches);
      for (const cb of [...(listeners.get(query) ?? [])]) cb({ matches });
    },
    listenerCount: (query: string) => listeners.get(query)?.size ?? 0,
  };
});

import { compactHead, isDesktop } from "../../src/layout";

const COMPACT_Q = "(max-width: 800px)";
const DESKTOP_Q = "(min-width: 721px)";

describe("layout.ts compactHead (compact header tier signal)", () => {
  afterEach(() => {
    mm.set(COMPACT_Q, false);
    mm.set(DESKTOP_Q, false);
  });

  it("is false at load when the (max-width: 800px) query does not match", () => {
    expect(compactHead()).toBe(false);
  });

  it("flips to true when the query's change event reports a match, and back", () => {
    mm.fire(COMPACT_Q, true);
    expect(compactHead()).toBe(true);
    mm.fire(COMPACT_Q, false);
    expect(compactHead()).toBe(false);
  });

  it("is synchronous — a subscriber re-runs on the same tick as the change event", () => {
    const seen: boolean[] = [];
    const dispose = createRoot((d) => {
      createEffect(() => seen.push(compactHead()));
      return d;
    });
    expect(seen).toEqual([false]);
    mm.fire(COMPACT_Q, true);
    expect(seen).toEqual([false, true]);
    mm.fire(COMPACT_Q, false);
    expect(seen).toEqual([false, true, false]);
    dispose();
  });

  it("listens to exactly one (max-width: 800px) query and leaves the 721px desktop breakpoint alone", () => {
    expect(mm.listenerCount(COMPACT_Q)).toBe(1);
    // 721–800 is both "desktop sidebar" and "compact header": two independent
    // facts, two independent signals.
    mm.fire(DESKTOP_Q, true);
    expect(isDesktop()).toBe(true);
    expect(compactHead()).toBe(false);
    mm.fire(COMPACT_Q, true);
    expect(compactHead()).toBe(true);
    expect(isDesktop()).toBe(true);
    mm.fire(COMPACT_Q, false);
    expect(compactHead()).toBe(false);
    expect(isDesktop(), "the tier never writes the desktop signal").toBe(true);
  });

  it("is seeded synchronously from the query at module load (no first-frame flash)", async () => {
    vi.resetModules();
    mm.set(COMPACT_Q, true);
    const fresh = await import("../../src/layout");
    expect(fresh.compactHead()).toBe(true);
    expect(fresh.isDesktop()).toBe(false);
  });
});
