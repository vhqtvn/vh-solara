// @vitest-environment jsdom
// TreeRow — presentational unit tests.
// docs/design/server-owned-tree.md §3 (self-contained node), §7, §8.
//
// TreeRow derives EVERY indicator from its `node` prop (no store, no selectors),
// so these tests render the component directly with mock callbacks and assert on
// the DOM. The bug-fix assertions (collapsed node shows agent chip + is right-
// clickable) are the load-bearing ones: they are what the legacy StubNode could
// NOT do (it omitted the chip and represented a different node type).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { TreeRow } from "../../src/components/TreeRow";
import type { TreeNode } from "../../src/sync/treeMap";
import type { TreeRowMenuProps } from "../../src/components/TreeRow";
import { setNameReplacements, refreshProjectSettings } from "../../src/projectSettings";

beforeEach(() => {
  localStorage.clear();
  setNameReplacements([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function baseNode(overrides: Partial<TreeNode> = {}): TreeNode {
  return {
    id: "n1",
    parentId: null,
    title: "Session One",
    activity: "idle",
    childCount: 0,
    loaded: true,
    flags: {
      pendingInput: false,
      subtreeNeedsInput: false,
      permission: false,
      archived: false,
      orphan: false,
    },
    updatedMs: 1_700_000_000_000,
    ...overrides,
  };
}

function nodeButton(container: HTMLElement, id = "n1"): HTMLElement {
  const el = container.querySelector(`.tree-node[data-node-id="${id}"]`);
  if (!el) throw new Error(`no tree-node button for ${id}`);
  return el as HTMLElement;
}

function twisty(container: HTMLElement): HTMLElement {
  const el = container.querySelector(".tree-twisty");
  if (!el) throw new Error("no tree-twisty");
  return el as HTMLElement;
}

// Seed project agent styles so agentDisplay() resolves a chip. The setter is
// module-private; the public path is refreshProjectSettings() over a stubbed fetch.
async function seedAgentStyles(styles: Record<string, unknown>): Promise<void> {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ agentStyles: styles }),
    }),
  );
  await refreshProjectSettings();
}

describe("TreeRow rendering (self-contained node, §3)", () => {
  it("renders the title via displayName", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ title: "Hello World" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).textContent).toContain("Hello World");
  });

  it("applies displayName replacement rules to the title (display-only)", async () => {
    // Seed a replacement rule that strips a [[TAG]] prefix for display.
    setNameReplacements([{ pattern: "^\\[\\[TAG\\]\\]\\s*", replacement: "", flags: "" }]);
    const { container } = render(() => (
      <TreeRow node={baseNode({ title: "[[TAG]] Real Title" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).textContent).toContain("Real Title");
    expect(nodeButton(container as unknown as HTMLElement).textContent).not.toContain("[[TAG]]");
  });

  it("renders NO agent chip when agent is absent", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({})} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-agent")).toBeNull();
  });

  it("renders NO agent chip when agent is present but undeclared in project styles", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ agent: "unknown" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-agent")).toBeNull();
  });

  it("renders an agent chip when agent + project style are present", async () => {
    await seedAgentStyles({ claude: { label: "Cl", color: "accent", style: "soft" } });
    const { container } = render(() => (
      <TreeRow node={baseNode({ agent: "claude" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const chip = nodeButton(container as unknown as HTMLElement).querySelector(".tree-agent");
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("Cl");
    expect(chip?.getAttribute("data-chip")).toBe("soft");
  });

  it("gives a status-coloured agent chip a text colour beside its fill colour (text tokens, not the mid-tone)", async () => {
    // The chip label used to inherit the agent colour outright — the status
    // MID-TONE (--ok / --warn / --danger), faint as text on light themes. The
    // row now publishes two inline vars: the fill colour and the text colour
    // (a status TEXT token for the status names, identical in dark themes).
    await seedAgentStyles({ claude: { label: "Cl", color: "ok", style: "soft" } });
    const { container } = render(() => (
      <TreeRow node={baseNode({ agent: "claude" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const chip = nodeButton(container as unknown as HTMLElement).querySelector(".tree-agent") as HTMLElement;
    expect(chip.style.getPropertyValue("--agent-color")).toBe("var(--ok)");
    expect(chip.style.getPropertyValue("--agent-color-fg")).toBe("var(--ok-fg)");
  });

  // BUG FIX #5 (core): a collapsed node STILL shows its agent chip. The legacy
  // StubNode explicitly omitted it because the server omitted per-session agent
  // data for collapsed subtrees. The server-owned tree makes every node self-
  // contained, so loaded:false no longer implies "no agent data".
  it("renders the agent chip on a COLLAPSED node (loaded:false) [bug fix #5]", async () => {
    await seedAgentStyles({ claude: { label: "Cl", color: "accent", style: "soft" } });
    const { container } = render(() => (
      <TreeRow
        node={baseNode({ agent: "claude", loaded: false, childCount: 3, descendantCount: 9 })}
        depth={0}
        selected={false}
        displayState="filtered"
        onSelect={() => {}}
        onToggle={() => {}}
      />
    ));
    const chip = nodeButton(container as unknown as HTMLElement).querySelector(".tree-agent");
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("Cl");
  });

  it("marks the twisty running (ring) and renders NO tree-spinner when activity is busy", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "busy" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    // The shimmering spinner block was removed from the label area — the twisty
    // running ring is now the sole busy signal.
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-spinner")).toBeNull();
    expect(twisty(container as unknown as HTMLElement).classList.contains("running")).toBe(true);
  });

  it("shows an error dot when activity is error", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "error" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".dot.error")).not.toBeNull();
  });

  it("marks the twisty running (ring) and renders NO retry dot when activity is retry (working signal)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "retry" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    // retry is part of `working()` → the ring is the signal, and no retry dot
    // renders. The .dot.retry SPAN was removed as dead markup (its
    // !isWorking() && isRetry() gate was unsatisfiable — working() includes
    // retry). What the null assertion below pins is the OUTCOME — no retry
    // dot ever RENDERS again: a future satisfiable retry-dot path would fail
    // it. (An exact re-add of the dead span itself stays invisible to DOM
    // assertions — that source-level absence is a code-review concern, not a
    // DOM concern.) The ring assertion is the load-bearing half of the pin.
    expect(twisty(container as unknown as HTMLElement).classList.contains("running")).toBe(true);
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".dot.retry")).toBeNull();
  });

  it("shows a needs-input dot when flags.pendingInput is true", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ flags: { ...baseNode().flags, pendingInput: true } })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".dot.needs-input")).not.toBeNull();
  });

  it("shows a needs-input dot when flags.subtreeNeedsInput is true (server subtree roll-up)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ flags: { ...baseNode().flags, subtreeNeedsInput: true } })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".dot.needs-input")).not.toBeNull();
  });

  it("does NOT show an error dot when activity is busy (busy suppresses priority dots)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "busy" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const btn = nodeButton(container as unknown as HTMLElement);
    expect(btn.querySelector(".dot.error")).toBeNull();
  });

  it("marks the twisty as a leaf when childCount===0", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ childCount: 0 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(twisty(container as unknown as HTMLElement).classList.contains("leaf")).toBe(true);
  });

  it("does NOT mark the twisty as a leaf when childCount>0 (even if loaded:false)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ childCount: 3, loaded: false })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(twisty(container as unknown as HTMLElement).classList.contains("leaf")).toBe(false);
  });

  it("applies the selected class when selected", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({})} depth={0} selected={true} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).classList.contains("selected")).toBe(true);
  });

  it("applies the sub class when depth>0", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({})} depth={2} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).classList.contains("sub")).toBe(true);
  });

  it("applies the running class when activity is busy", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "busy" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).classList.contains("running")).toBe(true);
  });
});

describe("TreeRow '▸ N' descendant badge (§3 descendantCount)", () => {
  it("shows the badge when collapsed (!loaded) with descendants", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ loaded: false, childCount: 3, descendantCount: 9 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const badge = nodeButton(container as unknown as HTMLElement).querySelector(".tree-count");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain("9");
    expect(badge?.textContent).toContain("▸");
  });

  it("does NOT show the badge when loaded (children are rendered below)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ loaded: true, childCount: 3, descendantCount: 9 })} depth={0} selected={false} displayState="expanded" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-count")).toBeNull();
  });

  it("does NOT show the badge when descendantCount is 0", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ loaded: false, childCount: 0, descendantCount: 0 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-count")).toBeNull();
  });

  it("does NOT show the badge when descendantCount is absent", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ loaded: false, childCount: 0 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-count")).toBeNull();
  });

  // FLOOD FIX: the badge must key off the RENDER-expanded prop, NOT node.loaded.
  // Under the new render-gate model a node can be loaded:true (children resident
  // in the flat map) but render-COLLAPSED (not on the active path, not user-
  // expanded). Such a node MUST still show the "▸ N" twisty badge so the user
  // knows it has children to expand. The old `!node.loaded` rule hid the badge
  // for every loaded node — which is exactly why a loaded coordinator flooded the
  // sidebar with its children instead of showing a collapsed badge.
  it("shows the badge on a LOADED node when displayState=filtered (render-collapsed) [flood fix]", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ loaded: true, childCount: 3, descendantCount: 9 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const badge = nodeButton(container as unknown as HTMLElement).querySelector(".tree-count");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain("▸");
    expect(badge?.textContent).toContain("9");
  });

  it("does NOT show the badge on a LOADED node when displayState=expanded (children rendered)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ loaded: true, childCount: 3, descendantCount: 9 })} depth={0} selected={false} displayState="expanded" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-count")).toBeNull();
  });
});

describe("TreeRow interactions (callbacks, no store)", () => {
  it("fires onSelect with the node id on row click", () => {
    const onSelect = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "pick" })} depth={0} selected={false} displayState="filtered" onSelect={onSelect} onToggle={() => {}} />
    ));
    nodeButton(container as unknown as HTMLElement, "pick").dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onSelect).toHaveBeenCalledWith("pick");
  });

  it("fires onToggle with the node id on twisty click", () => {
    const onToggle = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "tog", childCount: 2 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={onToggle} />
    ));
    twisty(container as unknown as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onToggle).toHaveBeenCalledWith("tog");
  });

  it("does NOT fire onSelect when the twisty is clicked (stopPropagation)", () => {
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ childCount: 2 })} depth={0} selected={false} displayState="filtered" onSelect={onSelect} onToggle={onToggle} />
    ));
    twisty(container as unknown as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onSelect).not.toHaveBeenCalled();
    expect(onToggle).toHaveBeenCalled();
  });

  it("does NOT fire onToggle when the row body is clicked (stopPropagation)", () => {
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ childCount: 2 })} depth={0} selected={false} displayState="filtered" onSelect={onSelect} onToggle={onToggle} />
    ));
    nodeButton(container as unknown as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onSelect).toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("does NOT fire onToggle for a structural leaf (childCount===0)", () => {
    const onToggle = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ childCount: 0 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={onToggle} />
    ));
    twisty(container as unknown as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onToggle).not.toHaveBeenCalled();
  });
});

describe("TreeRow context-menu wiring (bug fix #5: collapsed node right-clickable)", () => {
  // A collapsed node is a normal TreeRow (not a different type), so it carries
  // the menu triggers on its row button just like an expanded node. The legacy
  // StubNode row was not a first-class right-click target in the same way.
  it("spreads menuProps onto the row button and fires onContextMenu", () => {
    const menuProps: TreeRowMenuProps = {
      onContextMenu: vi.fn(),
      onTouchStart: vi.fn(),
      onTouchMove: vi.fn(),
      onTouchEnd: vi.fn(),
    };
    const { container } = render(() => (
      <TreeRow
        node={baseNode({ id: "rc", loaded: false, childCount: 3, descendantCount: 9 })}
        depth={0}
        selected={false}
        displayState="filtered"
        onSelect={() => {}}
        onToggle={() => {}}
        menuProps={menuProps}
      />
    ));
    const btn = nodeButton(container as unknown as HTMLElement, "rc");
    btn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 20 }));
    expect(menuProps.onContextMenu).toHaveBeenCalledWith(expect.anything());
  });

  it("a collapsed node carries data-node-id (right-clickable target exists)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "collapsed-target", loaded: false, childCount: 3, descendantCount: 9 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const btn = container.querySelector('[data-node-id="collapsed-target"]');
    expect(btn).not.toBeNull();
  });

  it("still opens the chat on row click when collapsed (not a different node type)", () => {
    const onSelect = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "open-collapsed", loaded: false, childCount: 3, descendantCount: 9 })} depth={0} selected={false} displayState="filtered" onSelect={onSelect} onToggle={() => {}} />
    ));
    nodeButton(container as unknown as HTMLElement, "open-collapsed").dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onSelect).toHaveBeenCalledWith("open-collapsed");
  });
});

// ── tree=2 UI parity: depth-based tree guides (P0-A) ──────────────────────────
// The tree renders FLAT because TreeRow drew no depth-based indent. These tests
// pin the OLD tree-guides markup (whose CSS already exists in
// legacy/20-session-tree.css lines 22-43): a `.tree-guides` span holds one
// `.tg-cell` rail per ancestor level (from `prefix: boolean[]`) plus a single
// `.tg-cell.tg-connector` for the node's own level (only when depth>0). A rail
// is `.rail` when that ancestor has a following sibling; the connector is `.last`
// when THIS node is the last child of its parent.
describe("TreeRow depth-based tree guides (P0-A, tree=2 UI parity)", () => {
  it("renders MORE .tg-cell elements at depth 2 than at depth 1 (prefix length drives indent)", () => {
    const { container: deepC } = render(() => (
      <TreeRow node={baseNode({ id: "deep" })} depth={2} prefix={[true, false]} isLast={false} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const { container: shallowC } = render(() => (
      <TreeRow node={baseNode({ id: "shallow" })} depth={1} prefix={[true]} isLast={false} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const deepCount = (deepC as unknown as HTMLElement).querySelectorAll(".tg-cell").length;
    const shallowCount = (shallowC as unknown as HTMLElement).querySelectorAll(".tg-cell").length;
    // depth-2 prefix [true,false] -> 2 rail cells + connector = 3;
    // depth-1 prefix [true]       -> 1 rail cell  + connector = 2.
    expect(deepCount).toBe(3);
    expect(shallowCount).toBe(2);
    expect(deepCount).toBeGreaterThan(shallowCount);
  });

  it("renders ZERO .tg-cell at depth 0 (no guides on roots)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({})} depth={0} prefix={[]} isLast={false} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect((container as unknown as HTMLElement).querySelectorAll(".tg-cell").length).toBe(0);
  });

  it("marks the connector .last when the node is the last child (isLast=true)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "last" })} depth={1} prefix={[true]} isLast={true} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const conn = (container as unknown as HTMLElement).querySelector(".tg-connector");
    expect(conn).not.toBeNull();
    expect(conn?.classList.contains("last")).toBe(true);
  });

  it("does NOT mark the connector .last when the node is not the last child (isLast=false)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "mid" })} depth={1} prefix={[true]} isLast={false} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const conn = (container as unknown as HTMLElement).querySelector(".tg-connector");
    expect(conn).not.toBeNull();
    expect(conn?.classList.contains("last")).toBe(false);
  });
});

// ── tree=2 UI parity: subtreeBusy collapsed-ancestor running ring (P1-B) ──────
// A collapsed ancestor of a running subagent previously showed NO busy signal
// because its OWN activity was idle. The server now ships a `subtreeBusy` flag
// (rolled up like subtreeNeedsInput); the client OR's it into isBusy so the
// collapsed ancestor of a busy descendant renders the twisty running ring.
describe("TreeRow subtreeBusy running ring (P1-B, tree=2 UI parity)", () => {
  // CRUX: collapsed ancestor of a busy descendant shows the running ring even
  // though the ancestor's own activity is idle.
  it("applies the twisty running ring when flags.subtreeBusy is true and activity is idle", () => {
    const { container } = render(() => (
      <TreeRow
        node={baseNode({ activity: "idle", flags: { ...baseNode().flags, subtreeBusy: true } })}
        depth={0}
        selected={false}
        displayState="filtered"
        onSelect={() => {}}
        onToggle={() => {}}
      />
    ));
    expect(twisty(container as unknown as HTMLElement).classList.contains("running")).toBe(true);
  });

  it("does NOT apply the twisty running ring when subtreeBusy is false and activity is idle", () => {
    const { container } = render(() => (
      <TreeRow
        node={baseNode({ activity: "idle", flags: { ...baseNode().flags, subtreeBusy: false } })}
        depth={0}
        selected={false}
        displayState="filtered"
        onSelect={() => {}}
        onToggle={() => {}}
      />
    ));
    expect(twisty(container as unknown as HTMLElement).classList.contains("running")).toBe(false);
  });

  it("does NOT apply the twisty running ring when subtreeBusy is absent (activity idle)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "idle" })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    expect(twisty(container as unknown as HTMLElement).classList.contains("running")).toBe(false);
  });

  // Regression guard: the OR did not break the self-busy path. A node whose own
  // activity is busy still shows the running ring regardless of subtreeBusy.
  it("still applies the twisty running ring when activity is busy and subtreeBusy is false (self-busy path intact)", () => {
    const { container } = render(() => (
      <TreeRow
        node={baseNode({ activity: "busy", flags: { ...baseNode().flags, subtreeBusy: false } })}
        depth={0}
        selected={false}
        displayState="filtered"
        onSelect={() => {}}
        onToggle={() => {}}
      />
    ));
    expect(twisty(container as unknown as HTMLElement).classList.contains("running")).toBe(true);
  });

  // The `running` class on .tree-node keys off isBusy; it must also be applied
  // for the subtree-busy case (consistent styling with the self-busy spinner).
  it("applies the running class when flags.subtreeBusy is true (activity idle)", () => {
    const { container } = render(() => (
      <TreeRow
        node={baseNode({ activity: "idle", flags: { ...baseNode().flags, subtreeBusy: true } })}
        depth={0}
        selected={false}
        displayState="filtered"
        onSelect={() => {}}
        onToggle={() => {}}
      />
    ));
    expect(nodeButton(container as unknown as HTMLElement).classList.contains("running")).toBe(true);
  });
});

// ── tree=2 UI parity: twisty "running" ring (P1) ─────────────────────────────
// The busy signal on a tree row is a pulsing accent stripe layered at the left
// edge of the twisty cell via .tree-twisty.running::after
// (legacy/20-session-tree.css) — ORTHOGONAL to the glyph: a busy row keeps its
// normal glyph (chevron / eye / noChild / filtered) and the stripe's opacity
// pulses while the glyph stays solid. This finally covers busy LEAVES too
// (which previously had no twisty busy-signal). The glyph precedence is 5-way:
// flat > leaf > temp(eye) > filtered(rail-and-bars) > chevron; isBusy no longer
// picks the glyph — it only toggles the `running` class on the button.
describe("TreeRow twisty running ring (P1)", () => {
  it("renders the filtered glyph AND the running class for a busy EXPANDABLE node (busy signal is glyph-orthogonal)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "busy", childCount: 2 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const t = twisty(container as unknown as HTMLElement);
    // The ring is the sole busy signal: the twisty button carries `running`.
    expect(t.classList.contains("running")).toBe(true);
    // The glyph swap is GONE — no .twisty-running span, and no shimmering
    // .tree-spinner in the row.
    expect(t.querySelector("span.twisty-running")).toBeNull();
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-spinner")).toBeNull();
    // A busy expandable node renders its NORMAL glyph — for the "filtered"
    // display state that is the rail-and-bars `filtered` glyph (rendered bare,
    // no span, so the chevron rotate rule cannot catch it). Pin its exact path
    // so a wrong icon can't pass as "some svg".
    const path = t.querySelector("svg.icon path");
    expect(path?.getAttribute("d")).toBe("M6 5v14M6 8h11M6 12h5M6 16h11");
    // The twisty must NOT carry the dimmed `leaf` class (the glyph renders at
    // full tone on an expandable node, not dimmed like the noChild terminal).
    expect(t.classList.contains("leaf")).toBe(false);
  });

  it("renders the noChild glyph AND the running class for a busy LEAF node (busy leaves finally get a signal)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "busy", childCount: 0 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const t = twisty(container as unknown as HTMLElement);
    // A busy leaf carries BOTH the leaf class (noChild terminal marker) AND the
    // running class (the pulsing ring around it).
    expect(t.classList.contains("leaf")).toBe(true);
    expect(t.classList.contains("running")).toBe(true);
    // The glyph is the noChild terminal marker — pin its exact path.
    const path = t.querySelector("svg.icon path");
    expect(path?.getAttribute("d")).toBe("M6 12h8M17 12h.01");
    // No glyph swap, no spinner.
    expect(t.querySelector("span.twisty-running")).toBeNull();
    expect(nodeButton(container as unknown as HTMLElement).querySelector(".tree-spinner")).toBeNull();
  });

  it("renders the filtered glyph with NO running ring for an IDLE expandable node", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "idle", childCount: 2 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const t = twisty(container as unknown as HTMLElement);
    // Idle expandable: no running ring (the `running` class is busy-only).
    expect(t.classList.contains("running")).toBe(false);
    // The "filtered" display state renders the rail-and-bars `filtered` glyph
    // BARE (no span wrapper) so the chevron rotate rule cannot catch it. Pin
    // its exact path so a wrong icon can't pass as "some svg".
    const path = t.querySelector("svg.icon path");
    expect(path?.getAttribute("d")).toBe("M6 5v14M6 8h11M6 12h5M6 16h11");
    expect(t.querySelector("span.twisty-running")).toBeNull();
  });

  it("still fires onToggle when a busy expandable node's twisty is clicked (the ring is a glyph-orthogonal overlay, not a new affordance)", () => {
    const onToggle = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "busy-tog", activity: "busy", childCount: 2 })} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={onToggle} />
    ));
    twisty(container as unknown as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onToggle).toHaveBeenCalledWith("busy-tog");
  });
});

// ── tree=2 UI parity: twisty eye glyph (children-diff activation marker) ──────
// The eye marks a node whose displayed children-list the current selection
// ALTERED vs its no-selection baseline (a collapsed/filtered ancestor whose
// rendered children differ when a descendant is selected). TreeRow takes `showEye`
// as a plain boolean (SessionTree derives it by diffing childrenForState(displayState)
// against childrenForState(persistedMode)); the eye is testable without that
// plumbing. The glyph precedence is flat > leaf > showEye(eye) >
// filtered|temp-without-eye(rail-and-bars) > chevron. Note a temp node that does
// NOT show the eye always has persistedMode==="filtered" (a collapsed-persisted
// temp node has an empty baseline and thus WOULD show the eye), so its fallback
// glyph is the filtered rail-and-bars — never blank.
describe("TreeRow twisty eye glyph (children-diff activation marker)", () => {
  it("renders the eye glyph (.twisty-temp) when showEye is true", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "idle", childCount: 2 })} depth={0} selected={false} displayState="temp" showEye={true} onSelect={() => {}} onToggle={() => {}} />
    ));
    const t = twisty(container as unknown as HTMLElement);
    const temp = t.querySelector("span.twisty-temp");
    expect(temp).not.toBeNull();
    // The eye glyph's outline path — pin it exactly so a wrong icon can't pass
    // as "some svg inside the span" (matches Icon.tsx `eye` path[0]).
    const path = temp?.querySelector("svg.icon path");
    expect(path?.getAttribute("d")).toBe("M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z");
    // The twisty must NOT carry the dimmed `leaf` class (the eye is on an
    // EXPANDABLE node, not a structural terminal marker).
    expect(t.classList.contains("leaf")).toBe(false);
  });

  // Success criterion 7: a temp node whose children-list is UNCHANGED by the
  // selection (showEye false) must render a sensible non-eye glyph — the
  // filtered rail-and-bars (its persisted-mode glyph), NOT a blank twisty.
  it("renders the FILTERED glyph (not eye, not blank) for a temp node with showEye=false", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({ activity: "idle", childCount: 2 })} depth={0} selected={false} displayState="temp" showEye={false} onSelect={() => {}} onToggle={() => {}} />
    ));
    const t = twisty(container as unknown as HTMLElement);
    // No eye.
    expect(t.querySelector("span.twisty-temp")).toBeNull();
    // The filtered rail-and-bars glyph (rendered bare, no span) — pin its path.
    const path = t.querySelector("svg.icon path");
    expect(path?.getAttribute("d")).toBe("M6 5v14M6 8h11M6 12h5M6 16h11");
  });

  it("still fires onToggle when an eye node's twisty is clicked (stays expandable)", () => {
    const onToggle = vi.fn();
    const { container } = render(() => (
      <TreeRow node={baseNode({ id: "temp-tog", activity: "idle", childCount: 2 })} depth={0} selected={false} displayState="temp" showEye={true} onSelect={() => {}} onToggle={onToggle} />
    ));
    twisty(container as unknown as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(onToggle).toHaveBeenCalledWith("temp-tog");
  });
});

// ── tree=2 UI parity: selected-row highlight on .tree-row (P0-B) ──────────────
// The `.tree-row` div had NO `selected` class even though CSS `.tree-row.selected`
// exists to paint the accent highlight. The `selected` prop was already applied
// to the inner `.tree-node` button, but the row-level highlight (which paints the
// whole row's background) was missing — these pin it on `.tree-row` itself.
describe("TreeRow selected-row highlight on .tree-row (P0-B, tree=2 UI parity)", () => {
  it("adds the `selected` class to the .tree-row element when selected (CSS .tree-row.selected target)", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({})} depth={0} selected={true} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const row = (container as unknown as HTMLElement).querySelector(".tree-row");
    expect(row).not.toBeNull();
    expect(row?.classList.contains("selected")).toBe(true);
  });

  it("does NOT add the `selected` class to the .tree-row element when not selected", () => {
    const { container } = render(() => (
      <TreeRow node={baseNode({})} depth={0} selected={false} displayState="filtered" onSelect={() => {}} onToggle={() => {}} />
    ));
    const row = (container as unknown as HTMLElement).querySelector(".tree-row");
    expect(row).not.toBeNull();
    expect(row?.classList.contains("selected")).toBe(false);
  });
});
