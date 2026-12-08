// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { syncThemeColorMeta } from "../../src/themeColorMeta";
import { onThemeApplied, resetCustomTheme, setCustomTheme, setThemeId } from "../../src/theme";

// <meta name="theme-color"> must follow the ACTIVE theme's `--bg`: Android
// Chrome paints a standalone PWA's status bar from the main-frame document's
// meta, and index.html's static #0a0c10 is only the pre-boot / splash fallback
// (kept equal to the manifest's theme_color — that AUTHORED pair is pinned by
// tests/unit/themeColorFallbackParity.test.ts). The real stylesheet cascade is
// exercised in the browser by tests/e2e/pwa.spec.ts (boot) and
// theme-palette.spec.ts (every catalog theme); this file pins the unit's own
// contract.
//
// jsdom limitation: it does NOT cascade stylesheet custom properties (the
// app's stylesheets are not even loaded here), so `--bg` is set INLINE on
// <html> — the same way the `custom` theme applies it (theme.ts →
// el.style.setProperty("--bg", …)). An inline custom property IS visible to
// jsdom's getComputedStyle, so the real read path runs (no stub).

const metaEl = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');

/** The inline `--bg` of <html> ("" clears it — the computed token then reads empty). */
function setBg(value: string): void {
  const style = document.documentElement.style;
  if (value === "") style.removeProperty("--bg");
  else style.setProperty("--bg", value);
}

/** A fresh document head carrying exactly index.html's static meta. */
function resetHead(): void {
  for (const m of Array.from(document.querySelectorAll('meta[name="theme-color"]'))) m.remove();
  const meta = document.createElement("meta");
  meta.setAttribute("name", "theme-color");
  meta.setAttribute("content", "#0a0c10");
  document.head.appendChild(meta);
}

beforeEach(() => {
  resetHead();
  setBg("");
});

afterEach(() => {
  // Leave the module-level theme signals on the defaults (setThemeId("dark")
  // also clears the custom theme's inline vars — applyTheme's non-custom arm).
  resetCustomTheme();
  setThemeId("dark");
  setBg("");
});

describe("syncThemeColorMeta", () => {
  it("writes the computed `--bg` into the existing meta (no second meta)", () => {
    setBg("#fdf6e3");
    expect(syncThemeColorMeta()).toBe("#fdf6e3");
    expect(metaEl()?.getAttribute("content")).toBe("#fdf6e3");
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
  });

  it("follows every change of `--bg`", () => {
    setBg("#ffffff");
    expect(syncThemeColorMeta()).toBe("#ffffff");
    setBg("#282a36");
    expect(syncThemeColorMeta()).toBe("#282a36");
    expect(metaEl()?.getAttribute("content")).toBe("#282a36");
  });

  it("is a no-op while `--bg` computes empty: the previous value stays", () => {
    setBg("");
    expect(syncThemeColorMeta()).toBe("");
    expect(metaEl()?.getAttribute("content")).toBe("#0a0c10"); // index.html's static fallback
    // …and after a successful sync an empty read never blanks the meta either
    // (stylesheets not applied yet must not cost the document its fallback).
    setBg("#123456");
    expect(syncThemeColorMeta()).toBe("#123456");
    setBg("");
    expect(syncThemeColorMeta()).toBe("");
    expect(metaEl()?.getAttribute("content")).toBe("#123456");
  });

  it("creates the meta (name + content) in <head> when the document has none", () => {
    metaEl()!.remove();
    expect(metaEl()).toBeNull();
    setBg("#0a0c10");
    expect(syncThemeColorMeta()).toBe("#0a0c10");
    const meta = metaEl();
    expect(meta).not.toBeNull();
    expect(meta?.getAttribute("name")).toBe("theme-color");
    expect(meta?.getAttribute("content")).toBe("#0a0c10");
    expect(meta?.parentElement).toBe(document.head);
  });

  it("does not touch the attribute when the value is unchanged (no needless theme-color churn)", () => {
    setBg("#fdf6e3");
    expect(syncThemeColorMeta()).toBe("#fdf6e3");
    const observer = new MutationObserver(() => {});
    observer.observe(metaEl()!, { attributes: true, attributeFilter: ["content"], attributeOldValue: true });
    try {
      // theme.ts's visibilitychange catch-up re-applies the theme on EVERY tab
      // thaw: N idempotent applies must not re-mutate the meta (a pointless
      // attribute write re-triggers the browser's theme-color observer).
      expect(syncThemeColorMeta()).toBe("#fdf6e3");
      expect(syncThemeColorMeta()).toBe("#fdf6e3");
      expect(observer.takeRecords()).toHaveLength(0);
      // Non-vacuous control: a REAL change is exactly one attribute mutation.
      setBg("#000000");
      expect(syncThemeColorMeta()).toBe("#000000");
      const records = observer.takeRecords();
      expect(records).toHaveLength(1);
      expect(records[0].oldValue).toBe("#fdf6e3");
      expect(metaEl()?.getAttribute("content")).toBe("#000000");
    } finally {
      observer.disconnect();
    }
  });

  it("fans out on every apply route through the onThemeApplied registry (the index.tsx wiring)", () => {
    // index.tsx registers `onThemeApplied(syncThemeColorMeta)` plus one direct
    // call. The custom theme writes its core vars inline — the one route whose
    // `--bg` jsdom can compute — so a theme change here is a real end-to-end
    // applyTheme() → registry fan-out → meta write, with no explicit sync call.
    const unregister = onThemeApplied(syncThemeColorMeta);
    try {
      setCustomTheme({ bg: "#123456" });
      setThemeId("custom"); // setThemeId → applyTheme → notifyThemeApplied
      expect(metaEl()?.getAttribute("content")).toBe("#123456");
      // A custom-field edit re-applies live (setCustomTheme → applyTheme).
      setCustomTheme({ bg: "#654321" });
      expect(metaEl()?.getAttribute("content")).toBe("#654321");
    } finally {
      unregister();
    }
    // Unregistered: the apply still runs (inline var moved) but the meta no
    // longer follows — the fan-out IS what kept it in step.
    setCustomTheme({ bg: "#abcdef" });
    expect(document.documentElement.style.getPropertyValue("--bg").trim()).toBe("#abcdef");
    expect(metaEl()?.getAttribute("content")).toBe("#654321");
  });
});
