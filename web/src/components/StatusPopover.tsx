import { createMemo, createResource, createRoot, createSignal, Show } from "solid-js";
import { oc } from "../api";
import { dismiss } from "../lib/a11y";
import { bindBackDismiss } from "../lib/backStack";
import ServersPanel from "./ServersPanel";
import Icon from "./Icon";

// Header status button + popover for Server / MCP / LSP / Plugins, mirroring
// opencode web's status popover. A small dot on the icon reflects MCP health:
// green = all connected, yellow = needs attention, gray = none/unknown.

export type McpHealth = "none" | "warn" | "ok";

// MCP health is read by two header consumers — this popover's dot and the
// compact tier's "Header actions" trigger (web/src/components/HeaderActions.tsx)
// — so the /mcp resource lives in ONE lazily created module singleton: a single
// fetch and a single memo serve both, however often StatusPopover remounts. It
// is created inside a zero-argument createRoot, which Solid never disposes (the
// module-singleton idiom of prefs.ts / theme.ts / ui.ts); the accessor is read
// from the CALLER's reactive scope, so consumers still subscribe to updates.
let healthMemo: (() => McpHealth) | null = null;

/**
 * "ok" = every MCP server connected, "warn" = at least one is not (or has a
 * status without being connected), "none" = no servers / no data yet.
 */
export function mcpHealth(): McpHealth {
  if (!healthMemo) {
    createRoot(() => {
      const [mcp] = createResource(() => oc.get<Record<string, any>>("/mcp"));
      const memo = createMemo<McpHealth>(() => {
        const entries = Object.values(mcp() || {});
        if (entries.length === 0) return "none";
        const statuses = entries.map((e: any) => e.status);
        if (statuses.some((s) => s && s !== "connected")) return "warn";
        return "ok";
      });
      healthMemo = () => memo();
    });
  }
  return healthMemo!();
}

// The props are all optional, so the popover keeps its standalone behaviour:
// omitted `open` / `setOpen` means an internal signal toggled by the trigger,
// and the trigger is shown unless `showTrigger` is false. App passes all three:
// it owns `serversOpen` because in the compact header tier (<= 800 CSS px) the
// trigger is not rendered — the "Servers" item of the Header actions overflow
// opens this same dialog, which keeps its single mount site here.
export default function StatusPopover(props: {
  open?: () => boolean;
  setOpen?: (v: boolean) => void;
  showTrigger?: boolean;
} = {}) {
  const [ownOpen, setOwnOpen] = createSignal(false);
  const isOpen = () => (props.open ? props.open() : ownOpen());
  const setOpen = (v: boolean) => (props.setOpen ? props.setOpen(v) : setOwnOpen(v));
  // Browser back dismisses the popover (and consumes its history entry).
  bindBackDismiss(isOpen, () => setOpen(false), "status");
  const dot = createMemo(() => mcpHealth());

  return (
    <div class="status-pop">
      <Show when={props.showTrigger !== false}>
        <button
          type="button"
          class="icon-btn status-btn"
          aria-label="Servers"
          data-tip="Server / MCP / LSP / Plugins"
          onClick={() => setOpen(!isOpen())}
        >
          <Icon name="layers" />
          <span
            class="status-dot"
            classList={{ ok: dot() === "ok", warn: dot() === "warn", none: dot() === "none" }}
          />
        </button>
      </Show>
      <Show when={isOpen()}>
        {/* The dismiss listener sits on the panel (mounted only while open), so
            it arms a tick AFTER the click that opened the popover — never on the
            permanent root: in the compact tier the opener (a "Header actions"
            overflow item) is OUTSIDE this root, and an always-armed root
            listener would read that same click as an outside click on an open
            popover and close it in the same dispatch. */}
        <div class="status-menu" role="dialog" aria-label="Servers" use:dismiss={() => isOpen() && setOpen(false)}>
          <ServersPanel />
        </div>
      </Show>
    </div>
  );
}
