import { createEffect, createSignal, on, Show } from "solid-js";
import { dismiss } from "../lib/a11y";
import { bindBackDismiss } from "../lib/backStack";
import { pathSelection } from "../code/frame";
import { mcpHealth } from "./StatusPopover";
import Icon from "./Icon";
import styles from "./HeaderActions.module.css";

// Compact header tier (<= 800 CSS px; web/src/App.tsx publishes the tier as
// data-head-tier="compact"): the ONE overflow that replaces the header's Code /
// Terminal / Servers / Project processes / Settings buttons, so the row reads
// Navigation · tabs · Usage donut · Notifications · this trigger with no
// collisions. Every item is a native button; each closes the menu before it
// calls back, and the callbacks are the very handlers the desktop buttons use
// (App owns them — one mount site each for AdminMenu, ManagedPanel and
// ServersPanel). It is not rendered in the full tier.

const basename = (p: string) => p.split(/[\\/]/).pop() || p;

export default function HeaderActions(props: {
  onOpenPath: (path: string) => void;
  onToggleCode: () => void;
  onToggleTerminal: () => void;
  onServers: () => void;
  onProcesses: () => void;
  onSettings: () => void;
  onAdmin: () => void;
  codeShowing: () => boolean;
  termOpen: () => boolean;
  /** The project declares repo-managed processes (shows "Project processes"). */
  managed: () => boolean;
  /** The managed config awaits trust, or changed and needs a review. */
  managedWarn: () => boolean;
}) {
  const [open, setOpen] = createSignal(false);
  const close = () => setOpen(false);
  // Browser back dismisses the menu (and consumes its history entry).
  bindBackDismiss(open, close, "headactions");

  // Path-like text captured when the trigger was PRESSED. The pointerdown
  // snapshot mirrors the desktop Code button (App.tsx): the tap itself
  // collapses the selection before `click` could read it. A keyboard open
  // (click with detail === 0) has no pointerdown and reads the live selection.
  // Cleared on every dismissal route (item, Escape, outside click, browser
  // back) by the effect below, so a reopened menu never shows a stale item.
  const [captured, setCaptured] = createSignal<string | null>(null);
  let pressed: string | null = null;
  createEffect(on(open, (o) => { if (!o) setCaptured(null); }));

  let triggerEl: HTMLButtonElement | undefined;
  let panelEl: HTMLDivElement | undefined;

  // Attention: an MCP server needs it, or the managed config needs a review.
  const attention = () => mcpHealth() === "warn" || props.managedWarn();

  const onTriggerPointerDown = () => { pressed = pathSelection(); };
  const onTriggerClick = (e: MouseEvent) => {
    const next = !open();
    if (next) setCaptured(e.detail === 0 ? pathSelection() : pressed);
    pressed = null;
    setOpen(next);
  };

  // An item closes the menu before calling back. Focus returns to the trigger
  // when the item had it (keyboard activation, or a tap in engines that focus
  // buttons), so a dialog the callback opens restores focus there on close.
  const run = (fn: () => void) => () => {
    if (panelEl?.contains(document.activeElement)) triggerEl?.focus();
    close();
    fn();
  };

  // Native buttons with an explicit accessible name equal to the visible
  // label (the row is a flex container, so the name is not left to text-node
  // concatenation). `pressed` → aria-pressed + the on highlight (the Code /
  // Terminal toggle state, as the desktop buttons' `on` class); `warn` → the
  // needs-review highlight, spelled out in the label (never colour alone).
  const item = (p: { label: string; icon: string; onClick: () => void; pressed?: () => boolean; warn?: () => boolean }) => (
    <button
      type="button"
      class={styles.item}
      classList={{ on: !!p.pressed?.(), warn: !!p.warn?.() }}
      aria-pressed={p.pressed ? p.pressed() : undefined}
      aria-label={p.label}
      onClick={run(p.onClick)}
    >
      <span class={styles.itemIcon}><Icon name={p.icon} size={16} /></span>
      <span class={styles.itemLabel}>{p.label}</span>
    </button>
  );

  return (
    <div
      class={styles.root}
      use:dismiss={{
        // Both routes are no-ops while the menu is closed. The root stays
        // mounted whether the menu is open or not, so these document
        // listeners live for its whole lifetime: an Escape pressed elsewhere
        // in the app (the composer, another dialog's field) must neither call
        // close nor pull focus onto the trigger.
        onClose: () => {
          if (open()) close();
        },
        onEscape: () => {
          if (!open()) return;
          close();
          triggerEl?.focus();
        },
      }}
    >
      <button
        type="button"
        class={`icon-btn ${styles.trigger}`}
        classList={{ "has-target": !!pathSelection() }}
        ref={triggerEl}
        aria-label={attention() ? "Header actions, needs attention" : "Header actions"}
        aria-haspopup="dialog"
        aria-expanded={open()}
        data-tip="Header actions"
        onPointerDown={onTriggerPointerDown}
        onClick={onTriggerClick}
      >
        <Icon name="more" />
        <Show when={attention()}>
          <span class="status-dot warn" />
        </Show>
      </button>

      <Show when={open()}>
        <div class={styles.menu} role="dialog" aria-label="Header actions" ref={panelEl}>
          <Show when={captured()}>
            {(p) => item({ label: `Open captured path: ${basename(p())}`, icon: "code", onClick: () => props.onOpenPath(p()) })}
          </Show>
          {item({ label: "Code", icon: "code", pressed: props.codeShowing, onClick: props.onToggleCode })}
          {item({ label: "Terminal", icon: "terminal", pressed: props.termOpen, onClick: props.onToggleTerminal })}
          {item({ label: "Servers", icon: "layers", onClick: props.onServers })}
          <Show when={props.managed()}>
            {item({
              label: props.managedWarn() ? "Project processes — needs review" : "Project processes",
              icon: "cpu",
              warn: props.managedWarn,
              onClick: props.onProcesses,
            })}
          </Show>
          {item({ label: "Settings", icon: "settings", onClick: props.onSettings })}
          {item({ label: "Server administration", icon: "info", onClick: props.onAdmin })}
        </div>
      </Show>
    </div>
  );
}
