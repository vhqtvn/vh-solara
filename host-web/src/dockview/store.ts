import { createSignal } from "solid-js";
import { createStore, produce } from "solid-js/store";
import type { DockviewApi, SerializedDockview } from "dockview-core";
import type {
  Attention,
  Activity,
  HostOps,
  LivenessState,
  PaneStatus,
  PaneVm,
  PaneToHost,
  Survival,
  SurvivalBaseline,
} from "./types";
import {
  hadSavedStateAtInit,
  loadWorkspaceSet,
  scheduleSave,
  serializeWorkspaceLayout,
  setSerializeAllFn,
  stageRuntimeWorkspaceLayout,
} from "./layoutPersistence";
import { dismissAnchoredSurfaces } from "../shell/popover";
import { nextPaneId } from "../state/mockData";

// Module-level singleton store. Signals created at module scope are fine in
// SolidJS: components that read them inside a tracking scope re-render on
// change. (Effects need a root — those live in the adapter component.)

/**
 * Closed-payload validator for the host-gesture message. The payload MUST be
 * exactly `{type:"host-gesture", gesture: GESTURE}` where GESTURE is one of the
 * closed set (`"layout-overlay-request"` | `"pane-activate"`) with NO other
 * fields (defense-in-depth: a poison field never reaches the focus/overlay
 * action). Returns true iff the payload matches the closed shape.
 */
function isClosedHostGesture(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const obj = data as Record<string, unknown>;
  if (obj.type !== "host-gesture") return false;
  if (
    obj.gesture !== "layout-overlay-request" &&
    obj.gesture !== "pane-activate"
  ) {
    return false;
  }
  // Reject ANY unknown field (closed set). The two known keys are type+gesture.
  const keys = Object.keys(obj);
  return keys.length === 2 && keys.includes("type") && keys.includes("gesture");
}

/** TAB-PAIRS: closed-set validator for the per-pane aggregate counts. The ONLY
 * acceptable value domain is a non-negative integer (a count). Returns false
 * for missing/undefined, fractions, negatives, NaN/Infinity, and non-numbers —
 * the status branch rejects the whole message when this fails on a PRESENT
 * value (an ABSENT count is defaulted to 0 before this runs; see the
 * mixed-version defaults in routeMessage's status case). Doubles as a type
 * guard so the validated value narrows to `number` for the PaneStatus store
 * write. */
function isValidCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

// ============================================================================
// MULTI-WORKSPACE MODEL
//
// The host shell models N workspaces, each its own isolated Dockview layout
// tree of server panes. Switching workspaces is CSS-visibility-only (see
// App.tsx's overlay stack) — every iframe stays permanently mounted in its own
// host, so a switch NEVER reloads any iframe (the load-bearing survival
// guarantee; proven by the workspace-switch survival gate).
//
// Per-workspace DockviewApis are registered here as each host mounts. The
// per-workspace HostOps facet is registered too, and hostOps() resolves the
// ACTIVE workspace's facet at call time so shell ops route to the active
// workspace's live tree.
//
// DISPLAY PROJECTION: the panes/focusedId/trayIds/isMaximized signals reflect
// ONLY the active workspace (the shell renders the active workspace's chrome).
// Background-workspace writes are guarded out at the mutator level; on a
// workspace switch the newly-active host re-syncs these signals from its api.
// Survival/liveness state (survivalMap etc.) is GLOBAL, keyed by paneId (pane
// ids are unique across the whole app), so it is NOT workspace-scoped — a
// background workspace's panes keep heartbeating and their identity survives.
// ============================================================================

export interface Workspace {
  id: string;
  name: string;
}

let wsSeq = 0;
/** Stable workspace id generator (unique within a session + across reloads when
 *  combined with the persisted set). */
function nextWsId(): string {
  wsSeq += 1;
  return `ws-${wsSeq}`;
}

/** Build the initial workspace set. When a valid v2 blob exists, restore the
 *  persisted set (+ active id); otherwise create a single default workspace
 *  whose id is the seed target for fleet/mock panes. */
function initWorkspaces(): {
  list: Workspace[];
  activeId: string;
  seedId: string | null;
} {
  const saved = loadWorkspaceSet();
  if (saved) {
    // Restore: workspace ids/names from the blob; advance the counter past any
    // numeric suffix so a runtime addWorkspace does not collide.
    for (const w of saved.workspaces) {
      const m = /^ws-(\d+)$/.exec(w.id);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > wsSeq) wsSeq = n;
      }
    }
    return {
      list: saved.workspaces.map((w) => ({ id: w.id, name: w.name })),
      activeId: saved.activeWorkspaceId,
      seedId: null, // blob present → each workspace cold-restores its own layout
    };
  }
  // No blob (first load): one default workspace; it seeds the fleet/mock fleet.
  const id = nextWsId();
  return { list: [{ id, name: "Workspace 1" }], activeId: id, seedId: id };
}

const initial = initWorkspaces();
// WORKSPACE STORE (fine-grained): a SolidJS store array, NOT a plain signal.
// This is load-bearing for renameWorkspace: the App.tsx overlay stack keys each
// DockviewHost by the Workspace object's REFERENTIAL IDENTITY. A signal-based
// rename that spreads a new object ({...w, name}) would change that identity →
// <For> unmounts + remounts that host → cold fromJSON → EVERY iframe in that
// workspace reloads (regresses the survival guarantee). The store lets rename
// mutate ONLY the `name` field (setStore(path, "name", x)) while the Workspace
// object reference is preserved → <For> keeps the row mounted → no reload.
// addWorkspace/closeWorkspace mutate the array; surviving items keep identity.
//
// EXPOSURE: callers throughout the shell use signal-style accessors
// (workspaces()). The store proxy is itself reactive, so wrapping it in a
// thin accessor preserves every existing call site AND keeps fine-grained
// field tracking (reading ws.name inside JSX tracks just that field).
const [workspacesStore, setWorkspacesStore] = createStore<Workspace[]>(initial.list);
function workspaces(): Workspace[] {
  return workspacesStore;
}
const [activeWorkspaceId, setActiveWorkspaceIdSignal] = createSignal<string>(
  initial.activeId,
);

// HOST-LAYER ORDER (creation order — the DOM-stability half of the 2026-10-09
// order decoupling): a parallel store holding the SAME Workspace object
// references in CREATION order. App.tsx's host-layer <For> iterates THIS
// array, never workspaces(): reorderWorkspace reorders the canonical DISPLAY
// array only, so a reorder never DOM-moves an existing host layer — a
// DOM-moved iframe re-creates its browsing context and RELOADS (the blocker
// this decouples; store-level referential identity is necessary but NOT
// sufficient). Semantics (HOST-LAYER STABILITY RULE): seeded from the
// restored blob order at cold boot (= last-saved user order); addWorkspace
// APPENDS; closeWorkspace REMOVES; nothing else ever mutates it. The
// set-equality obligation hostLayerOrder() ≡ open workspaces() (same ids,
// never a stale/closed workspace) holds by construction — every mutation
// site mirrors both stores. Visual neutrality: layers are absolutely
// positioned inset:0 overlays where only the active one is visible, so DOM
// order among layers carries no layout meaning; creation order must NEVER
// leak into display order (strip, overflow, priorityFit, and the blob all
// stay driven by workspaces()).
const [hostLayerStore, setHostLayerStore] = createStore<Workspace[]>(
  initial.list.slice(),
);
/** The host-layer render order (creation order — see hostLayerStore). <For>
 *  keys by the SAME Workspace object references as workspaces(), so add/close
 *  never remounts other hosts and reorderWorkspace NEVER mutates this array. */
export function hostLayerOrder(): Workspace[] {
  return hostLayerStore;
}
/** The workspace that should seed the fleet/mock fleet on cold init (the default
 *  workspace when there was no saved blob; null otherwise). Runtime-added workspaces
 *  are never seed targets — they start empty (the empty-workspace affordance). */
const seedWorkspaceId: string | null = hadSavedStateAtInit() ? null : initial.seedId;

export { workspaces, activeWorkspaceId };

/** True iff this workspace should seed the fleet/mock fleet at cold init. Only
 *  the default workspace when there was no saved blob; false for every other
 *  workspace (restored-from-blob or runtime-added). */
export function shouldSeedWorkspace(wsId: string): boolean {
  return seedWorkspaceId !== null && wsId === seedWorkspaceId;
}

/** Register the serializer the debounced persistence writer calls, sourced from
 *  the live workspace list + the per-workspace DockviewApi registry. Registered
 *  once at module load so scheduleSave() always has a current snapshot. */
setSerializeAllFn(() => {
  const list = workspaces();
  return {
    activeWorkspaceId: activeWorkspaceId(),
    workspaces: list.map((ws) => ({
      id: ws.id,
      name: ws.name,
      layout: workspaceApis.get(ws.id)?.toJSON() ?? null,
    })),
  };
});

// ---- workspace add / close / activate --------------------------------------

/** Per-workspace "became active" re-sync callback (registered by each host's
 *  controller so the display signals re-project from the now-active api on a
 *  switch). Keyed by workspace id. */
const workspaceSyncCbs = new Map<string, () => void>();
export function registerWorkspaceSync(wsId: string, cb: () => void): void {
  workspaceSyncCbs.set(wsId, cb);
}
export function unregisterWorkspaceSync(wsId: string): void {
  workspaceSyncCbs.delete(wsId);
}

/**
 * Switch the active workspace. CSS-visibility-only (App.tsx's overlay stack
 * toggles classes); this does NOT touch any DockviewApi, dispose any host, or
 * reload any iframe. After setting the signal, the newly-active workspace's
 * sync callback re-projects the display signals (panes/focus/tray/maximize)
 * from its api. If that host has not mounted yet (a freshly-created workspace),
 * its onMount will sync itself when it becomes active.
 */
export function setActiveWorkspace(id: string): void {
  if (id === activeWorkspaceId()) return;
  if (!workspaces().some((w) => w.id === id)) return; // unknown ws — no-op
  setActiveWorkspaceIdSignal(id);
  scheduleSave(); // remember the active workspace for the next reload
  workspaceSyncCbs.get(id)?.();
}

/**
 * Create + activate a new workspace. The new host mounts empty — no seed
 * (only the default workspace on a first-ever load seeds the fleet) — UNLESS
 * `layout` is given (the named-layout LOAD path): the saved-shape blob is
 * STAGED for the fresh workspace id BEFORE the store push, so by the time
 * App.tsx's <For> renders the new DockviewHost and its onMount runs
 * applyColdRestoreForWorkspace, the staged layout is consumed through the
 * SAME cold-restore pipeline a reload-restored workspace gets (validation +
 * repair + fraction materialization + one-shot fromJSON, before any iframe
 * exists — the HARD RULE holds). Never mutates any LIVE workspace's tree.
 * Returns the new workspace id. Triggers a debounced save so the workspace
 * set (now including the instantiated layout, once its api registers) persists.
 */
export function addWorkspace(name?: string, layout?: SerializedDockview): string {
  const id = nextWsId();
  const ws: Workspace = {
    id,
    name: name?.trim() || `Workspace ${workspaces().length + 1}`,
  };
  if (layout) stageRuntimeWorkspaceLayout(id, layout);
  setWorkspacesStore(produce((list) => { list.push(ws); }));
  setHostLayerStore(produce((layers) => { layers.push(ws); })); // creation-order append (same ref)
  setActiveWorkspaceIdSignal(id);
  scheduleSave();
  return id;
}

/**
 * Move a workspace one slot left (-1) or right (+1) in the canonical order.
 * IDENTITY-PRESERVING by construction — the same discipline as renameWorkspace:
 * the produce mutation splices the EXISTING Workspace object out and re-inserts
 * the SAME reference, so <For> (which keys workspaces by reference) never
 * remounts a host and no iframe reloads. Boundary moves (first-left /
 * last-right) are no-ops. The array IS the canonical order everywhere (strip
 * render, overflow hidden-list, priorityFit tie-break, blob serialization),
 * so one mutation + scheduleSave is the whole effect — v3 persists order
 * implicitly as array order; NO schema change. Deliberately does NOT touch
 * hostLayerOrder(): the host layer renders in CREATION order (store-top
 * hostLayerStore) — reordering it would DOM-move host layers and a
 * DOM-moved iframe re-creates its browsing context = RELOAD (the 2026-10-09
 * fence-extension decoupling; see hostLayerStore's comment).
 */
export function reorderWorkspace(id: string, dir: -1 | 1): void {
  const list = workspaces();
  const i = list.findIndex((w) => w.id === id);
  if (i < 0) return; // unknown ws — no-op
  const j = i + dir;
  if (j < 0 || j >= list.length) return; // boundary — no-op
  setWorkspacesStore(
    produce((arr) => {
      const [ws] = arr.splice(i, 1);
      arr.splice(j, 0, ws); // SAME object reference — identity preserved
    }),
  );
  scheduleSave(); // array order is the persisted order (v3 blob, no schema change)
}

/**
 * The ACTIVE workspace's layout in the SAVED (fractional v3) shape — the exact
 * serialization the persistence writer produces (api.toJSON() → fractionize;
 * see serializeWorkspaceLayout). Read-only (toJSON never mutates), safe to
 * call anytime. Returns null when there is no active workspace/api yet (the
 * brief cold-init window). This is the capture primitive the named-layouts
 * save path (HostOps.saveLayout) uses — one serialization helper, no second
 * format.
 */
export function captureActiveLayout(): SerializedDockview | null {
  const ws = activeWorkspaceId();
  const api = ws ? workspaceApis.get(ws) : undefined;
  if (!api) return null;
  return serializeWorkspaceLayout(api);
}

/**
 * ALL workspaces' layouts + the active workspace's NAME (the master named-
 * layout capture primitive — HostOps.saveMasterLayout). One entry per
 * workspace in workspaces() order; each layout is the SAME fractional v3
 * serialization captureActiveLayout produces (null for a workspace whose api
 * has not registered yet — the brief mount window; the master saver SKIPS
 * such entries rather than persisting a would-restore-empty snapshot). Names,
 * not ids: ids re-mint on load anyway (addWorkspace mints fresh ids; pane
 * ids are re-minted by the staged-restore pipeline), so only names are
 * durable in a master snapshot.
 */
export function captureAllLayouts(): {
  activeWorkspaceName: string | null;
  workspaces: { name: string; layout: SerializedDockview | null }[];
} {
  const activeId = activeWorkspaceId();
  const activeName =
    workspaces().find((w) => w.id === activeId)?.name ?? null;
  return {
    activeWorkspaceName: activeName,
    workspaces: workspaces().map((ws) => ({
      name: ws.name,
      layout: workspaceApis.get(ws.id)
        ? serializeWorkspaceLayout(workspaceApis.get(ws.id)!)
        : null,
    })),
  };
}

/**
 * Close (destroy) a workspace. Removing it from the workspaces signal makes
 * SolidJS <For> unmount that workspace's DockviewHost, whose onCleanup calls
 * api.dispose() (the SINGLE dispose — do NOT dispose here too, or Dockview
 * double-disposes). Disposing DOES reload that workspace's iframes — acceptable
 * because the workspace is being DESTROYED, not switched (switching is CSS-only
 * and never reloads). Refuses to close the last remaining workspace so the shell
 * never has zero. Returns true when closed.
 */
export function closeWorkspace(id: string): boolean {
  const list = workspaces();
  if (list.length <= 1) return false; // never zero workspaces
  if (!list.some((w) => w.id === id)) return false;
  setWorkspacesStore(
    produce((arr) => {
      const i = arr.findIndex((w) => w.id === id);
      if (i >= 0) arr.splice(i, 1);
    }),
  );
  // Mirror the removal into the creation-order host layer (set-equality
  // obligation: a stale layer would leak an orphaned iframe host).
  setHostLayerStore(
    produce((layers) => {
      const li = layers.findIndex((w) => w.id === id);
      if (li >= 0) layers.splice(li, 1);
    }),
  );
  // Drop the closed workspace's single-grid-pane entry (per-ws keyed, so it
  // would otherwise linger for the lifetime of the shell).
  setSingleGridPaneByWs((prev) => {
    if (!(id in prev)) return prev;
    const next = { ...prev };
    delete next[id];
    return next;
  });
  // If we closed the active workspace, activate a remaining one (its host's
  // onCleanup + the active-switch sync handle display teardown). The destroyed
  // workspace's host unmounts via the <For> store change → onCleanup disposes.
  if (activeWorkspaceId() === id) {
    const remaining = workspaces();
    if (remaining.length > 0) {
      setActiveWorkspaceIdSignal(remaining[0].id);
      workspaceSyncCbs.get(remaining[0].id)?.();
    }
  }
  // Recompute per-ws aggregates so a deleted ws's needs-you count drops
  // immediately (its panes' status entries are cleared via onDidRemovePanel →
  // unregisterPane → recomputeAggregates, but this covers the count-for-the-
  // deleted-ws-id itself going absent from the byWs map).
  recomputeAggregates();
  scheduleSave();
  return true;
}

/** Rename a workspace. SURVIVAL-SAFE: mutates ONLY the `name` field of the
 *  existing Workspace object via the SolidJS store (setStore(path, "name", x)),
 *  preserving the object's referential identity. This is load-bearing: App.tsx's
 *  overlay stack keys each DockviewHost by reference, so a spread-new-object
 *  rename would unmount + remount that host → cold fromJSON → EVERY iframe in it
 *  reloads (regresses the survival guarantee). The store mutation keeps <For>
 *  from re-mounting the row while still reactively updating the label text.
 *  Idempotent no-op when the name is empty after trim. Persists via scheduleSave. */
export function renameWorkspace(id: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  setWorkspacesStore(
    (w) => w.id === id,
    "name",
    trimmed,
  );
  scheduleSave();
}

// ============================================================================
// PER-WORKSPACE DOCKVIEW API + OPS REGISTRY
// ============================================================================

const workspaceApis = new Map<string, DockviewApi>();
export function registerWorkspaceApi(wsId: string, api: DockviewApi): void {
  workspaceApis.set(wsId, api);
}
export function unregisterWorkspaceApi(wsId: string): void {
  workspaceApis.delete(wsId);
}
export function workspaceApiFor(wsId: string): DockviewApi | undefined {
  return workspaceApis.get(wsId);
}

/** The per-workspace HostOps facet, registered by each controller. hostOps()
 *  resolves the ACTIVE workspace's facet so shell ops route to the active tree. */
const workspaceOpsByWs = new Map<string, HostOps>();
export function registerWorkspaceOps(wsId: string, ops: HostOps): void {
  workspaceOpsByWs.set(wsId, ops);
}
export function unregisterWorkspaceOps(wsId: string): void {
  workspaceOpsByWs.delete(wsId);
}

// ---- legacy single-facet accessor (kept for the shell's hostOps() reads) ----
// The shell (App, Tabstrip, AddServer) calls hostOps() and optional-chains the
// method it needs. With multi-workspace, hostOps() resolves the ACTIVE
// workspace's facet at call time, so a click always lands in the active tree.
let hostOpsRef: HostOps | null = null;
export function setHostOps(ops: HostOps): void {
  hostOpsRef = ops;
}
export function hostOps(): HostOps | null {
  const ws = activeWorkspaceId();
  if (ws) {
    const ops = workspaceOpsByWs.get(ws);
    if (ops) return ops;
  }
  // Fall back to the legacy single facet (the first host to mount registers it
  // before the workspace map is populated) so nothing breaks during the brief
  // cold-init window. User clicks always land post-mount.
  return hostOpsRef;
}

// ============================================================================
// DISPLAY PROJECTION (active workspace only)
//
// panes / focusedId / trayIds / isMaximized reflect the ACTIVE workspace. Writes
// are guarded by the writer's workspace id (background writes are dropped); the
// active host's sync callback re-derives them from its api on a switch.
// ============================================================================

const [panes, setPanes] = createSignal<PaneVm[]>([]);
const [focusedId, setFocusedId] = createSignal<string | null>(null);
const [trayIds, setTrayIds] = createSignal<string[]>([]);
const [isMaximized, setIsMaximized] = createSignal<boolean>(false);
const [connected, setConnected] = createSignal<boolean>(false);
// P1: count of ACTIVE-workspace panes whose session needs operator input
// (needs_permission or needs_reply). Drives the workspace-aggregate badge.
// Recomputed on every status store and on every active-workspace pane-list
// change (setPanesVm). P1 scope: active-workspace aggregate only (background
// workspaces' panes are not in the display projection); the per-pane header
// indicator carries the load-bearing signal regardless of workspace.
const [needsYouCount, setNeedsYouCount] = createSignal<number>(0);
// P3: count of ACTIVE-workspace panes whose activity is "running". ORPHANED by
// the statusbar removal (the deleted Statusbar's "M running" attention-hub text
// was its only consumer; nothing reads it now). Recomputed in recomputeAggregates
// alongside needsYouCount (same trigger/scope) so it stays accurate pending a
// re-wire to a future overlay/tabstrip surface or outright removal; kept for now
// to avoid touching recomputeAggregates in a comment-sweep slice.
const [runningCount, setRunningCount] = createSignal<number>(0);
// PER-WORKSPACE needs-you counts (ALL workspaces, not just active). A signal
// holding a Record<wsId, count>; recomputed in recomputeAggregates on every
// status store + active-ws pane-list change. Each workspace tab reads its own
// count via needsYouCountFor(wsId); the count is only stored when > 0 (absent
// ⇒ 0). Background-workspace needy sessions are the ones the operator can't
// see on the active grid — surfacing them on EVERY tab is the whole point.
// Mirrors rankNeedy()'s pane→ws mapping (workspaceApiFor(wsId).panels).
const [needsYouByWs, setNeedsYouByWs] = createSignal<Record<string, number>>({});
// TAB-PAIRS: per-workspace ordered (running|unread) pairs, one per pane in the
// workspace's LIVE serialized panel order (api.panels — the same iteration the
// display projection's syncPanes uses; groups.flatMap(group.panels), which
// fromJSON reproduces from the persisted layout, so the order is stable across
// reload). Recomputed in recomputeAggregates alongside needsYouByWs (same
// triggers: every status store, setPanesVm, unregisterPane, closeWorkspace).
// A pane with NO status yet reports (0|0) — the neutral placeholder that keeps
// pair POSITIONS stable; the Tabstrip's zero-fork hides the whole run when
// every pair is (0|0). statusByPane is the ONLY data source (server-reported
// SPA aggregates) — the host never derives or persists these numbers itself.
const [pairsByWs, setPairsByWs] = createSignal<Record<string, { running: number; unread: number }[]>>({});
// SINGLE-GRID-PANE (per-workspace, ALL workspaces): true when exactly ONE pane
// is visible in the workspace's grid — trayed/floating panes do not count and
// a tabbed/stacked group counts as one. The controller publishes
// `gridPaneCount() === 1` (HostController.pushHeaderStates + syncPanes), so
// this follows the same semantic the collapse guard already uses. It places
// the focus cue: a single-pane workspace hides the pane-level accent top band
// and underlines its ACTIVE workspace tab instead (Tabstrip reads
// isSingleGridPaneFor(wsId); DockviewHost mirrors each workspace's own value
// onto `.dockview-root[data-single-grid-pane]` for pane.css). The hide rule is
// deliberately NOT scoped to the pane's location: in a single-grid-pane
// workspace an ACTIVE TRAYED/floating pane has no band either — the floating
// window's own chrome is its cue, and the tab underline stays. Keyed per
// workspace and NOT active-guarded — a hidden workspace keeps its own state,
// so switching tabs needs no re-layout and cannot flicker. Absent ⇒ false
// (multi-pane or empty).
const [singleGridPaneByWs, setSingleGridPaneByWs] = createSignal<Record<string, boolean>>({});
// Layout overlay: the source pane id (in the ACTIVE workspace) whose bounds the
// overlay is anchored to, or null when closed. Set by routeMessage on a valid
// host-gesture (source-bound) and by HostOps.openLayoutOverlay (the DEV test
// bridge). Cleared by HostOps.closeLayoutOverlay, on workspace switch, and when
// the source pane is removed (App.tsx effects). Workspace-scoped by construction
// (only the active workspace's pane can be the source). The LayoutOverlay
// component reads this + toggles the `.is-overlay-source` focus badge on the
// matching pane element imperatively (see shell/LayoutOverlay.tsx).
const [overlaySourcePaneId, setOverlaySourcePaneId] = createSignal<string | null>(null);

// ATTENTION-NOTIFY: needsYouByWs is exported as the REACTIVE re-evaluation
// trigger for the needs-you notification manager (attentionNotify.ts). It is
// recomputed (fresh object → the signal always notifies) on EVERY status
// store, pane-list change, unregister, and workspace close — exactly the
// change set that can alter the global needy set.
export { panes, focusedId, trayIds, isMaximized, connected, needsYouCount, runningCount, overlaySourcePaneId, needsYouByWs };

/** Needs-you count for a SPECIFIC workspace (its panes whose attention is
 * needs_permission or needs_reply). Reactive: tracks needsYouByWs(). Returns 0
 * for an unknown/empty workspace. Used by the per-tab badge so a background
 * workspace's needy sessions are visible on its tab. */
export function needsYouCountFor(wsId: string): number {
  return needsYouByWs()[wsId] ?? 0;
}

/** TAB-PAIRS: the ordered (running|unread) pairs for a SPECIFIC workspace, one
 * per pane in the live serialized panel order (stable across reload). Reactive:
 * tracks pairsByWs() (recomputed on every status store + pane-list change).
 * Returns [] for an unknown workspace / one whose api has not registered yet
 * (renders as no pairs — visually identical to the all-zero fork). The host
 * renders exactly these server-reported numbers; it never derives them. */
export function statusPairsFor(wsId: string): { running: number; unread: number }[] {
  return pairsByWs()[wsId] ?? [];
}

/** Recompute the active-workspace attention aggregates (needs-you + running)
 *  AND the per-workspace needs-you counts (ALL workspaces) from the current
 *  pane view-model + global status store. Called after a status store, after
 *  setPanesVm, on unregisterPane, and on closeWorkspace. Cheap: a small linear
 *  scan over the active panes + one pass over each workspace's live panels. */
function recomputeAggregates(): void {
  let need = 0;
  let run = 0;
  for (const p of panes()) {
    const st = statusByPane.get(p.id);
    if (!st) continue;
    if (st.attention === "needs_permission" || st.attention === "needs_reply") need++;
    if (st.activity === "running") run++;
  }
  setNeedsYouCount(need);
  setRunningCount(run);
  // Per-workspace needs-you counts (ALL workspaces, not just active). Maps each
  // pane to its owning workspace via the live Dockview apis (same pattern as
  // rankNeedy). Only stores entries for workspaces with count > 0; absent ⇒ 0.
  const byWs: Record<string, number> = {};
  const pairs: Record<string, { running: number; unread: number }[]> = {};
  for (const ws of workspaces()) {
    const api = workspaceApis.get(ws.id);
    if (!api) continue;
    let wn = 0;
    for (const panel of api.panels) {
      const st = statusByPane.get(panel.id);
      if (st && (st.attention === "needs_permission" || st.attention === "needs_reply")) {
        wn++;
      }
    }
    if (wn > 0) byWs[ws.id] = wn;
    // TAB-PAIRS: one (running|unread) per pane, in the live serialized panel
    // order (stable across reload — see the pairsByWs decl). A pane whose
    // status has not landed yet contributes the neutral (0|0).
    pairs[ws.id] = api.panels.map((panel) => {
      const st = statusByPane.get(panel.id);
      return st
        ? { running: st.runningCount, unread: st.unreadCount }
        : { running: 0, unread: 0 };
    });
  }
  setNeedsYouByWs(byWs);
  setPairsByWs(pairs);
}

/** Clear the display projection (used by a host on unmount / dispose so a
 *  destroyed workspace's panes do not linger in the active view). */
export function clearDisplayFor(wsId: string): void {
  if (wsId !== activeWorkspaceId()) return;
  setPanes([]);
  setFocusedId(null);
  setTrayIds([]);
  setIsMaximized(false);
}

// ---- per-pane survival + document-liveness tracking -----------------------
// See docs/heartbeat-protocol.md for the full contract. This state is GLOBAL
// (keyed by paneId; pane ids are unique across the whole app), NOT workspace-
// scoped, so a background workspace's panes keep heartbeating and their identity
// survives a workspace switch unchanged. In brief:
//   - survivalMap[paneId]   = last ACCEPTED heartbeat's Survival identity
//   - baselineMap[paneId]   = first-observed identity (survival-gate reference)
//   - configuredOrigin[id]  = the pane's server origin (from params.url); the
//                             host rejects heartbeats whose event.origin differs
//                             (constraint #3 — origin-only is insufficient)
//   - pendingLoad[id]       = set on iframe load; the first post-load heartbeat
//                             is accepted as the new identity (constraint #4),
//                             and must echo the issued challenge nonce
//                             (expectedNonce[id]) when one is outstanding
//   - reloadDetectedAt[id]  = when a reload (identity change) was last observed;
//                             the "reloaded" indicator state shows for a window
//                             after this, then reverts to "document alive"
//   - titleFor(paneId)      = last reported pane title (survives a workspace
//                             switch because it is NOT active-workspace-scoped;
//                             syncPanes reads from it so a background pane's
//                             title update is not lost on the next switch)
//
// The `connected` signal above is a GLOBAL "any heartbeat ever accepted" flag —
// it is INTERNAL (the DEV test bridge + a few specs wait on it for readiness).
// The user-visible indicator uses livenessFor() (Q1-C states), never `connected`.

/** Liveness thresholds (see docs/heartbeat-protocol.md §6). */
const STALE_MS = 3000; // ≈12 missed beats at 4 Hz → "no recent signal"
const RELOAD_SHOW_MS = 4000; // "reloaded" display window before reverting to alive
const CLOCK_TICK_MS = 500; // ≈2 Hz re-evaluation

const survivalMap = new Map<string, Survival>();
const baselineMap = new Map<string, SurvivalBaseline>();
const configuredOrigin = new Map<string, string>();
// P4 decision #7 (unavailable-server state): a revision signal bumped on every
// bindPaneOrigin / unregisterPane so the Tabstrip can reactively re-evaluate
// whether each tab's server still has a bound pane. The Set of origins is
// derived from configuredOrigin on read; this signal is what makes that read
// reactive (configuredOrigin itself is a plain Map, not a signal).
const [originRevision, setOriginRevision] = createSignal(0);
const pendingLoad = new Map<string, boolean>();
const reloadDetectedAt = new Map<string, number>();
const titleByPane = new Map<string, string>();
// P1 session-attention: last-reported status per pane (GLOBAL — survives
// workspace switches, like titleByPane). Keyed by paneId; the host NEVER trusts
// a sender-claimed server id (the pane is identified by its bound
// contentWindow, exactly like heartbeats/routes). See web/src/statusEmitter.ts.
const statusByPane = new Map<string, PaneStatus>();
// P3 NEXT tiebreak: host-latched timestamp recording when each pane transitioned
// into its current needs-you state (attention none → non-none). GLOBAL (keyed by
// paneId). Honestly host-side — "when the host learned of the need", NOT when
// the SPA-side attention changed (there is no SPA-side changedAt source; P1
// omitted it). Exists solely to make the NEXT hero button deterministic +
// oldest-first. Cleared on transition back to attention "none" or on unregister.
const firstNeedsYouAt = new Map<string, number>();
// expectedNonce[id] = the challenge nonce the host issued for the pane's current
// pending load (constraint #4). Set in sendHandshake; verified in routeMessage:
// while pendingLoad is true, the first post-load heartbeat MUST echo this value
// or it is rejected as stale (identity NOT established). Always set for real
// panes (the renderer issues a handshake on every load); undefined only for the
// DEV scratch-pane surface when no handshake has been issued yet.
const expectedNonce = new Map<string, string>();
// contentWindow → paneId, so the single message listener can route heartbeats.
const sourceMap = new WeakMap<Window, string>();

// Monotonic-ish clock tick (≈2 Hz) so staleness + the reloaded window expire
// reactively. Read inside livenessFor() to make the SolidJS tracking re-evaluate.
const [nowTick, setNowTick] = createSignal<number>(Date.now());
if (typeof window !== "undefined") {
  window.setInterval(() => setNowTick(Date.now()), CLOCK_TICK_MS);
}

export function survivalFor(id: string): Survival | undefined {
  return survivalMap.get(id);
}
export function baselineFor(id: string): SurvivalBaseline | undefined {
  return baselineMap.get(id);
}
export function resetBaseline(id: string): void {
  // Force a fresh baseline from the current heartbeat (used after a known
  // reload, e.g. a negative control, so the NEXT assertion compares against
  // the post-reload identity).
  const s = survivalMap.get(id);
  if (s) baselineMap.set(id, { mountTs: s.mountTs, nonce: s.nonce, connId: s.connId });
  else baselineMap.delete(id);
}

/** Bind a pane's configured server origin (constraint #3 origin check). */
export function bindPaneOrigin(id: string, origin: string): void {
  configuredOrigin.set(id, origin);
  setOriginRevision((n) => n + 1); // P4 #7: Tabstrip unavailable-state reactivity
}
export function configuredOriginFor(id: string): string | undefined {
  return configuredOrigin.get(id);
}

/**
 * The set of currently-bound server origins across ALL panes (P4 decision #7).
 * REACTIVE: depends on originRevision (bumped on bind/unbind), so a Tabstrip
 * consumer re-evaluates when a pane opens/closes — this is what lets a tab go
 * aria-disabled the moment its server's last pane closes. Returns a fresh Set
 * each call (cheap: small N). */
export function boundOrigins(): Set<string> {
  void originRevision(); // track
  const s = new Set<string>();
  for (const o of configuredOrigin.values()) s.add(o);
  return s;
}

/** The challenge nonce the host issued for a pane's current pending load. */
export function expectedNonceFor(id: string): string | undefined {
  return expectedNonce.get(id);
}

/** Last reported title for a pane (GLOBAL — survives workspace switches). */
export function titleFor(id: string): string | undefined {
  return titleByPane.get(id);
}
// P1: host-side length cap on ingested titles (defense-in-depth). Titles are
// OpenCode-authored plain session/project text (safe), but a cross-origin
// payload is capped at ingress so a pathological/malicious value can never
// blow up the header DOM or the persisted layout. ~120 chars matches typical
// session-title lengths with wide headroom.
const TITLE_CAP = 120;
function capTitle(t: string): string {
  return t.length > TITLE_CAP ? t.slice(0, TITLE_CAP) : t;
}
export function setTitleFor(id: string, title: string): void {
  titleByPane.set(id, capTitle(title));
}

/** Last reported session-attention status for a pane (GLOBAL — survives
 *  workspace switches). Source-bound to the pane's contentWindow; the host
 *  never trusts a sender-claimed id. */
export function statusFor(id: string): PaneStatus | undefined {
  return statusByPane.get(id);
}
/** P3 NEXT tiebreak: host-latched timestamp of when this pane transitioned into
 *  its current needs-you state (undefined/0 when not currently needs-you). The
 *  latch is updated in setStatusFor on the none→non-none transition. */
export function firstNeedsYouAtFor(id: string): number | undefined {
  return firstNeedsYouAt.get(id);
}
/** Test/INTERNAL setter for a pane's status (capped title + stored globally).
 *  Recomputes the active-workspace needs-you aggregate and mirrors the status
 *  into the active projection's PaneVm so SolidJS shell components react. */
function setStatusFor(paneId: string, status: PaneStatus): void {
  // P3 firstNeedsYouAt latch: record when the HOST learned a pane transitioned
  // into a needs-you state (attention none → non-none). This is honestly
  // host-side ("when the host first saw the need via a status message"), NOT a
  // claim about when the SPA-side attention changed (P1 omitted a changedAt
  // source). It exists solely to make the NEXT hero button's tiebreak
  // deterministic + oldest-first. Cleared when the pane returns to attention
  // "none" or unregisters. Captured BEFORE the overwrite so the transition is
  // detectable.
  const prevAttention = statusByPane.get(paneId)?.attention ?? "none";
  if (prevAttention === "none" && status.attention !== "none") {
    firstNeedsYouAt.set(paneId, Date.now());
  } else if (status.attention === "none") {
    firstNeedsYouAt.delete(paneId);
  }
  // Cap the title ONCE at ingress (defense-in-depth) so both the status store
  // and the title store carry the capped value consistently.
  const capped: PaneStatus = { ...status, title: capTitle(status.title) };
  statusByPane.set(paneId, capped);
  if (capped.title) titleByPane.set(paneId, capped.title);
  setPanes((list) =>
    list.map((p) => (p.id === paneId ? { ...p, status: capped, title: capped.title || p.title } : p)),
  );
  recomputeAggregates();
}

// ---- [DEV/TEST] scratch protocol pane --------------------------------------
// A self-contained mini-pane for deterministic protocol-logic e2e (origin/
// window/nonce rejection) WITHOUT a real heartbeating iframe. The scratch pane
// binds a sentinel source object + configured origin + a pending load; tests
// probe it via routeMessage(sentinel, origin, payload). It is NOT a Dockview
// panel (no iframe, no real heartbeat stream), so probes have full control over
// timing/nonce/origin. Cleaned up via unregisterPane(id). Used only by the
// DEV-only window.__host bridge (see hostController.installTestBridge).
const scratchSentinels = new Map<string, object>();
export function bindScratchSource(id: string, origin: string): object {
  bindPaneOrigin(id, origin);
  noteIframeLoad(id);
  const sentinel: object = {};
  scratchSentinels.set(id, sentinel);
  sourceMap.set(sentinel as Window, id);
  return sentinel;
}
export function scratchSource(id: string): object | undefined {
  return scratchSentinels.get(id);
}

/**
 * Mark that the pane's iframe just (re)loaded. Sets the pending-load flag so the
 * NEXT accepted heartbeat establishes a fresh identity for this document
 * (constraint #4). Called by the renderer on the iframe `load` event and by the
 * `naiveReload` negative-control hook (which bypasses the renderer's listener).
 */
export function noteIframeLoad(id: string): void {
  pendingLoad.set(id, true);
}

/**
 * Issue the document-liveness handshake (constraint #2 + #4) to a pane's bound
 * content window. Carries a fresh challenge nonce the SPA echoes back; targeted
 * to the pane's configured origin (never '*'). Used by the renderer on iframe
 * load and by the `naiveReload` negative-control hook. The issued nonce is
 * remembered (expectedNonce) so routeMessage can verify the first post-load
 * heartbeat against it. No-op if the pane has no configured origin yet.
 */
export function sendHandshake(id: string): void {
  const origin = configuredOrigin.get(id);
  if (!origin) return;
  // Generate + remember the challenge for this load (constraint #4: the host
  // knows the expected value before accepting a heartbeat). Stored whenever a
  // handshake is issued; the first post-load heartbeat must echo it.
  const nonce = genNonce();
  expectedNonce.set(id, nonce);
  const cw = lookupContentWindow(id);
  if (cw) cw.postMessage({ type: "vh-host-handshake", nonce }, origin);
}

/** Fresh challenge nonce (crypto.randomUUID with a Math.random fallback). */
export function genNonce(): string {
  const c = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && "randomUUID" in c) return c.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Compute the Q1-C document-liveness state for a pane. Reads `nowTick` so the
 * result is reactive (staleness + the reloaded window expire without another
 * heartbeat arriving). This is document/SPA liveness ONLY — never SSE/realtime.
 */
export function livenessFor(id: string): LivenessState {
  void nowTick(); // track the clock so staleness re-evaluates
  const s = survivalMap.get(id);
  if (!s) return "no-signal";
  if (Date.now() - s.lastSeen > STALE_MS) return "no-signal";
  const reloadedAt = reloadDetectedAt.get(id);
  if (reloadedAt !== undefined && Date.now() - reloadedAt < RELOAD_SHOW_MS) {
    return "reloaded";
  }
  return "alive";
}

export function unregisterPane(id: string): void {
  survivalMap.delete(id);
  baselineMap.delete(id);
  configuredOrigin.delete(id);
  setOriginRevision((n) => n + 1); // P4 #7: Tabstrip unavailable-state reactivity
  pendingLoad.delete(id);
  reloadDetectedAt.delete(id);
  expectedNonce.delete(id);
  titleByPane.delete(id);
  statusByPane.delete(id);
  firstNeedsYouAt.delete(id);
  setPanes((list) => list.filter((p) => p.id !== id));
  setTrayIds((list) => list.filter((t) => t !== id));
  setFocusedId((cur) => (cur === id ? null : cur));
  recomputeAggregates();
}

/**
 * SEND PANE TO WORKSPACE — serialize-recreate ONLY (operator decision (3), the
 * accepted-loss contract). dockview-core has no cross-instance move and the
 * renderer never reparents iframes, so the moved pane is SERIALIZED ({url,
 * label, route?} params — never iframe DOM state; scroll/unsaved input/SSE do
 * NOT survive, the reloaded badge is the visible signal) and re-created in the
 * target:
 *
 *  • existing target — target api.addPanel (the addServer precedent:
 *    renderer:"always", split-right off the target's active panel when one
 *    exists, else absolute);
 *  • null target (NEW workspace) — addWorkspace(undefined, one-panel staged
 *    layout): the staged cold-restore pipeline consumes it at the fresh host's
 *    mount, RE-MINTING the pane id (reIdLayoutPanels — pane ids are global
 *    host-store keys, so the live source id must never be reused while the
 *    source workspace still holds it). Auto-names "Workspace N"; rename is
 *    available after (decision (4)).
 *
 * The source pane is then removed via src api.removePanel, which routes the
 * controller's onDidRemovePanel hook → unregisterPane (pane-keyed global-state
 * cleanup) + syncPanes automatically. Finally auto-switches to the target
 * (decision (5)). Returns the target workspace id, or null when the move was
 * refused (unknown pane, pane params not serializable, same-workspace target,
 * or an unmounted target host).
 */
export function movePaneToWorkspace(
  paneId: string,
  targetWsId: string | null,
): string | null {
  // Locate the source api by pane membership (pane ids are globally unique).
  let srcWsId: string | null = null;
  let srcApi: DockviewApi | null = null;
  for (const [wsId, api] of workspaceApis) {
    if (api.getPanel(paneId)) {
      srcWsId = wsId;
      srcApi = api;
      break;
    }
  }
  if (!srcWsId || !srcApi) return null; // unknown pane — no-op
  if (targetWsId !== null && targetWsId === srcWsId) return null; // same ws — no-op
  const panel = srcApi.getPanel(paneId);
  if (!panel) return null;
  const params = (panel.params ?? {}) as {
    url?: string;
    label?: string;
    route?: string;
  };
  // The serialization contract: {url,label} must be present (isFleetEntry
  // shape — the same gate the cold-restore pipeline applies to the staged
  // panel). Without them there is nothing to re-create; refuse rather than
  // mint a broken pane.
  if (typeof params.url !== "string" || typeof params.label !== "string") {
    return null;
  }
  const title = panel.title;

  let targetId: string;
  if (targetWsId === null) {
    // NEW workspace carrying exactly the moved pane. Saved-shape one-panel
    // layout (branch root + single leaf; fractions are optional — the
    // materializer splits fraction-less children into equal shares). The
    // staged panel entry mirrors dockview's own panel serialization
    // (toJSON: id/contentComponent/renderer/title/params) so the cold-restore
    // deserializer recreates it as an iframe pane; reIdLayoutPanels mints the
    // fresh pane id at consume time (the "pane-move" placeholder never goes
    // live). Group ids are per-dockview-instance namespaces — a fixed id is
    // safe in a brand-new host.
    const pid = "pane-move";
    const onePanelLayout = {
      grid: {
        root: {
          type: "branch",
          data: [
            {
              type: "leaf",
              data: { id: "move-group", views: [pid], activeView: pid },
            },
          ],
        },
      },
      panels: {
        [pid]: {
          id: pid,
          contentComponent: "iframe",
          renderer: "always",
          title,
          params: { ...params },
        },
      },
    };
    targetId = addWorkspace(undefined, onePanelLayout as unknown as SerializedDockview);
  } else {
    const dst = workspaceApis.get(targetWsId);
    if (!dst) return null; // target host not mounted — refuse (should not happen for a live ws)
    const ref = dst.activePanel ?? undefined;
    const created = dst.addPanel({
      id: nextPaneId(),
      component: "iframe",
      renderer: "always",
      params: { ...params },
      position: ref ? { referencePanel: ref, direction: "right" } : undefined,
    });
    created.api.setActive();
    targetId = targetWsId;
  }
  // Remove from the SOURCE — the controller's onDidRemovePanel hook routes
  // unregisterPane (global pane-keyed cleanup) + syncPanes automatically.
  srcApi.removePanel(panel);
  // Auto-switch to the target (decision (5)) so the moved pane is in view.
  setActiveWorkspace(targetId);
  scheduleSave(); // belt-and-suspenders; onDidLayoutChange already saved both trees
  return targetId;
}

// ---- shell view-model mutators (called by the controller from dockview) ----
// Each takes the writer's workspace id and is a no-op when that workspace is
// not active (the active host re-derives these from its api on a switch). This
// keeps the display projection purely active-workspace-scoped.

/** Replace the active-workspace pane projection with a full rebuild (used by
 *  a controller's syncPanes/syncAll so the display mirrors the active api exactly,
 *  including on a workspace switch). No-op when wsId is not active. */
export function setPanesVm(wsId: string, vms: PaneVm[]): void {
  if (wsId !== activeWorkspaceId()) return;
  setPanes(vms);
  // Re-derive the attention aggregates for the now-active pane set (status is
  // GLOBAL; a workspace switch must re-tally the visible panes' attention).
  recomputeAggregates();
}

export function setFocused(wsId: string, id: string | null): void {
  if (wsId !== activeWorkspaceId()) return;
  setFocusedId(id);
}

export function setTray(wsId: string, ids: string[]): void {
  if (wsId !== activeWorkspaceId()) return;
  setTrayIds(ids);
}

export function setMaximized(wsId: string, v: boolean): void {
  if (wsId !== activeWorkspaceId()) return;
  setIsMaximized(v);
}

/** Is `wsId` a single-grid-pane workspace (exactly one pane visible in its
 *  grid)? Reactive: tracks the per-workspace record. False when unknown. */
export function isSingleGridPaneFor(wsId: string): boolean {
  return singleGridPaneByWs()[wsId] ?? false;
}

/** Publish a workspace's single-grid-pane state (controller writer; the value
 *  is `gridPaneCount() === 1`). Unlike the display mutators above this is NOT
 *  active-guarded: every workspace keeps its own entry so a hidden workspace's
 *  tab still renders the right cue. Identity-preserving — an unchanged value
 *  keeps the same Record object, so nothing downstream re-renders. */
export function setSingleGridPane(wsId: string, v: boolean): void {
  setSingleGridPaneByWs((prev) => {
    if ((prev[wsId] ?? false) === v) return prev;
    return { ...prev, [wsId]: v };
  });
}

// ---- layout overlay state (active-workspace-scoped) ------------------------
// The overlay source pane lives in the ACTIVE workspace. openOverlayFor is
// workspace-guarded (no-op when wsId is not active) so a stale/​background call
// cannot project a hidden workspace's pane into the overlay. closeOverlay is
// unconditional (always safe to clear).

/** Open the layout overlay anchored to `paneId`. No-op when `wsId` is not the
 *  active workspace (the overlay is a visible active-workspace UI). Idempotent:
 *  re-anchoring (a second valid request while open) just swaps the source. */
export function openOverlayFor(wsId: string, paneId: string): void {
  if (wsId !== activeWorkspaceId()) return;
  setOverlaySourcePaneId(paneId);
}
/** Close the layout overlay (clears the source pane id). Always safe. */
export function closeOverlay(): void {
  setOverlaySourcePaneId(null);
}

// `connected` is set internally by routeMessage (any heartbeat ever accepted).
// It is INTERNAL — exported for read, never set from outside the store.

// ---- central message router (ONE listener for all panes) ------------------

export type RouteReason =
  | "ignored-non-pane-to-host"
  | "rejected:unknown-source" // wrong window (constraint #3)
  | "rejected:origin-mismatch" // wrong origin (constraint #3)
  | "rejected:stale-nonce" // wrong/stale nonce: foreign while pendingLoad, or stale w/o a load (constraint #4)
  | "accepted:first-after-load" // established new identity
  | "accepted:reload" // established new identity AND identity changed (reload)
  | "accepted:stable" // identity unchanged
  | "accepted:non-heartbeat"; // title/route (source-bound display only)

export interface RouteResult {
  routed: boolean; // matched a known pane (source-bound)
  paneId: string | null;
  accepted: boolean;
  reason: RouteReason;
}

/**
 * Route + apply one inbound message. Extracted from onMessage so the DEV test
 * bridge can synthesize messages (origin/window/nonce tests) through the SAME
 * path the real listener uses. `src` is the MessageEvent.source window; for a
 * synthetic probe the caller may pass the bound contentWindow of a pane.
 *
 * Heartbeats are accepted only when source+origin bind to a pane (constraint
 * #3) AND the nonce is fresh per the load lifecycle (constraint #4). title/
 * route messages are accepted on source-binding alone (display-only, no
 * liveness semantics — see docs/heartbeat-protocol.md §5). Titles are stored
 * GLOBALLY (titleByPane) so they survive a workspace switch; the active-
 * workspace projection's setPanes is only touched when the pane belongs to the
 * active workspace.
 */
export function routeMessage(
  src: Window | null,
  origin: string,
  data: unknown,
): RouteResult {
  if (!data || typeof data !== "object") return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
  const d = data as Partial<PaneToHost>;
  if (typeof d.type !== "string") {
    return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
  }

  const paneId = src ? (sourceMap.get(src) ?? null) : null;
  if (!paneId) {
    return { routed: false, paneId: null, accepted: false, reason: "rejected:unknown-source" };
  }

  switch (d.type) {
    case "heartbeat": {
      // Validate the minimal payload shape (constraint #5). A malformed/spoofed
      // heartbeat is ignored entirely rather than polluting state with
      // undefined identity fields.
      if (
        typeof d.mountTs !== "number" ||
        typeof d.nonce !== "string" ||
        typeof d.uptime !== "number"
      ) {
        return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
      }
      // Constraint #3: origin must match the pane's configured server origin.
      const expected = configuredOrigin.get(paneId);
      if (expected !== undefined && origin !== expected) {
        return { routed: true, paneId, accepted: false, reason: "rejected:origin-mismatch" };
      }
      const mountTs = d.mountTs;
      const nonce = d.nonce;
      const uptime = d.uptime;
      const prev = survivalMap.get(paneId);

      // Constraint #4: nonce freshness via the load lifecycle.
      if (pendingLoad.get(paneId)) {
        // While a load is pending, the first heartbeat must echo the challenge
        // nonce the host issued for THIS load (sendHandshake stored it in
        // expectedNonce). A foreign nonce is REJECTED as stale — identity is
        // NOT established and pendingLoad stays set (treated like a wrong-
        // origin/wrong-window rejection). When no challenge was issued (DEV
        // scratch surface only), there is nothing to verify against, so the
        // first post-load heartbeat is accepted as before.
        const issued = expectedNonce.get(paneId);
        if (issued !== undefined && nonce !== issued) {
          return { routed: true, paneId, accepted: false, reason: "rejected:stale-nonce" };
        }
        // First heartbeat after a (re)load — establishes this document's
        // identity. If a previous identity existed and differs, this is a reload.
        pendingLoad.set(paneId, false);
        const isReload =
          !!prev && (prev.mountTs !== mountTs || prev.nonce !== nonce);
        applyAccepted(paneId, d, mountTs, nonce, uptime);
        if (isReload) reloadDetectedAt.set(paneId, Date.now());
        setConnected(true);
        return {
          routed: true,
          paneId,
          accepted: true,
          reason: isReload ? "accepted:reload" : "accepted:first-after-load",
        };
      }
      // No pending load: the heartbeat must carry the established identity's
      // nonce, else it's stale (a previous document's heartbeat or a spoof).
      if (prev && prev.nonce === nonce) {
        applyAccepted(paneId, d, mountTs, nonce, uptime);
        setConnected(true);
        return { routed: true, paneId, accepted: true, reason: "accepted:stable" };
      }
      return { routed: true, paneId, accepted: false, reason: "rejected:stale-nonce" };
    }
    case "title": {
      // Store the title GLOBALLY so it survives a workspace switch; then update
      // the active projection only if this pane is currently displayed.
      setTitleFor(paneId, d.title!);
      setPanes((list) =>
        list.map((p) => (p.id === paneId ? { ...p, title: d.title! } : p)),
      );
      return { routed: true, paneId, accepted: true, reason: "accepted:non-heartbeat" };
    }
    case "route": {
      // Capture the SPA's route change so it persists per-pane and restores on
      // reload. Source-bound (like title — display-only, no liveness semantics).
      // updateRoute updates panel params WITHOUT reloading the iframe (the
      // renderer has no update() → survival-safe); scheduleSave writes the URL
      // hash + localStorage mirror. The route is restored into the iframe src
      // at the NEXT cold creation (reload) so the SPA deep-links itself.
      if (typeof d.route === "string") {
        hostOps()?.updateRoute?.(paneId, d.route);
        scheduleSave();
      }
      return { routed: true, paneId, accepted: true, reason: "accepted:non-heartbeat" };
    }
    case "status": {
      // P1 session-attention. Source-bound (keyed by the pane's bound
      // contentWindow, NEVER a sender-claimed id). Validate the minimal payload
      // shape; a malformed/spoofed status is ignored entirely. The host NEVER
      // trusts a sender-claimed serverId: `dir`+`session` are the SPA's routing
      // vocabulary, and the SERVER is implied by the pane the message came from.
      //
      // TRUST TIER (stricter than title/route): status carries
      // `attention: needs_reply|needs_permission`, which drives operator
      // NEXT/attention routing — a forged needs-you is trust-destroying. So
      // status follows the HEARTBEAT trust tier (origin-checked), NOT the
      // title/route tier (source-binding-only, which is display-only with no
      // liveness/attention semantics). A bound WindowProxy survives a
      // cross-origin navigation, so a hijacked/navigated iframe could otherwise
      // inject a forged needs_permission/needs_reply; the origin check below
      // prevents that. Q1-C document-liveness stays driven by heartbeats only;
      // status is display/attention only.
      // MIXED-VERSION STATUS DEFAULTS (c-F2): the fleet is multi-server by
      // design and staggered updates make mixed worker versions the norm, so
      // the status contract has ACCRETED — `following` (added 45c3e7f) and
      // `runningCount`/`unreadCount` (added f834430) sit atop the original
      // six required fields (type, dir, session, title, attention, activity).
      // Policy: an ABSENT accreted field gets an honest default —
      // `following`→true (the pre-following semantic: every pre-45c3e7f
      // worker was a tail-follower by construction) and counts→0 — because
      // wholesale rejection of a legacy status masks MORE than a default
      // does: it silently drops that pane's needs_permission/needs_reply
      // visibility, and an invisible absent badge hides more than a visible
      // (0|0) pair. A PRESENT-but-invalid value still rejects the WHOLE
      // message (non-boolean `following`; fractional/negative/NaN counts;
      // out-of-vocabulary attention/activity checked below) — junk is junk,
      // and the six original fields remain required with no defaults. The
      // anti-spoof boundary is unchanged: the ORIGIN CHECK below (heartbeat
      // trust tier) is what stops a forged status, not field presence.
      // Own-property gate: an accreted field defaults ONLY when the key is
      // ABSENT (`in`), never when it is present with value `undefined` — a
      // structured-clone postMessage payload preserves present-`undefined`
      // keys, and PRESENT-but-invalid (incl. `undefined`) rejects the whole
      // message below. `=== undefined` alone cannot make that distinction.
      const following = "following" in d ? d.following : true;
      const runningCount = "runningCount" in d ? d.runningCount : 0;
      const unreadCount = "unreadCount" in d ? d.unreadCount : 0;
      if (
        typeof d.dir !== "string" ||
        typeof d.session !== "string" ||
        typeof d.title !== "string" ||
        typeof d.attention !== "string" ||
        typeof d.activity !== "string" ||
        typeof following !== "boolean" ||
        !isValidCount(runningCount) ||
        !isValidCount(unreadCount)
      ) {
        return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
      }
      // Constraint #3 (heartbeat trust tier): origin must match the pane's
      // configured server origin. Mirrors the heartbeat branch's check exactly.
      // A bound WindowProxy survives a cross-origin navigation; source-binding
      // alone is NOT sufficient for an attention-driving message. Rejected here
      // → status/title/needsYou are NOT mutated.
      const expected = configuredOrigin.get(paneId);
      if (expected !== undefined && origin !== expected) {
        return { routed: true, paneId, accepted: false, reason: "rejected:origin-mismatch" };
      }
      const attention = d.attention as Attention;
      const activity = d.activity as Activity;
      // Closed-set check: reject out-of-vocabulary values rather than storing
      // an arbitrary string (defense-in-depth against a spoofed/malformed post).
      if (
        attention !== "none" &&
        attention !== "needs_reply" &&
        attention !== "needs_permission"
      ) {
        return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
      }
      if (
        activity !== "running" &&
        activity !== "idle" &&
        activity !== "done_unread" &&
        activity !== "error" &&
        activity !== "unknown"
      ) {
        return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
      }
      setStatusFor(paneId, {
        dir: d.dir,
        session: d.session,
        title: d.title,
        attention,
        activity,
        following,
        runningCount,
        unreadCount,
      });
      return { routed: true, paneId, accepted: true, reason: "accepted:non-heartbeat" };
    }
    case "host-gesture": {
      // Layout-overlay gesture (triple bare-Ctrl / 3-finger-tap) + pane-activate forward
      // (cross-origin activation bridge). CLOSED payload: the message MUST be
      // exactly {type:"host-gesture", gesture: GESTURE} where GESTURE is one of
      // the closed set, with NO other fields (the host derives the source pane
      // from event.source — there are no sender-claimed IDs, and a poison field
      // must never reach the action). Reject any unknown field before acting.
      if (!isClosedHostGesture(data)) {
        return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
      }
      // TRUST TIER: heartbeat/status tier (origin-checked). A forged overlay
      // request would focus a pane + pop an overlay (an operator-action side
      // effect), and a forged activate would steal focus + redirect attention
      // (NEXT / overlay actions), so source-binding alone (which a bound
      // WindowProxy survives) is insufficient. Mirror the status branch's origin
      // check exactly.
      const expected = configuredOrigin.get(paneId);
      if (expected !== undefined && origin !== expected) {
        return { routed: true, paneId, accepted: false, reason: "rejected:origin-mismatch" };
      }
      const gesture = (data as { gesture: string }).gesture;
      if (gesture === "layout-overlay-request") {
        // Activate the source pane + open the overlay. The pane is derived from
        // event.source (already bound to paneId above); the payload carries no id
        // and the host trusts none.
        hostOps()?.openLayoutOverlay?.(paneId);
        return { routed: true, paneId, accepted: true, reason: "accepted:non-heartbeat" };
      }
      // gesture === "pane-activate": the cross-origin activation bridge. The SPA
      // forwarded this because a tap inside its iframe does not bubble to the
      // host (so Dockview's native onDidActivePanelChange never fired). Call
      // focusPane(sourcePaneId) → setActive() → onDidActivePanelChange → the
      // focus indicator (is-active + the 2px accent top band, or the active-tab
      // underline in a single-grid-pane workspace) moves to this pane.
      //
      // ANCHORED-POPOVER DISMISSAL (the cross-boundary outside-click): a tap
      // inside a pane never reaches this document's pointerdown (cross-origin
      // iframe), so the surface stack's outside-click pass cannot see it — a
      // VALID activation IS the tap signal. Dismiss every anchored surface (the
      // tabstrip popovers) BEFORE the idempotent focus no-op below: a tap on an
      // already-focused pane changes nothing about focus, but the tap still
      // happened and must close the popovers. Anchor-less surfaces (the layout
      // overlay) are skipped by the dismiss pass — its pane-activate
      // composition is the explicit same-pane/different-pane handling below.
      // Note the dismissal therefore also fires on focus/focusin-derived
      // activations, not just literal taps — same signal, same meaning:
      // attention moved into a pane.
      dismissAnchoredSurfaces();
      //
      // IDEMPOTENT: if this pane is already the focused pane, no-op (don't
      // thrash — the SPA throttles to once per focus session, but the host
      // defends independently). The message is still ACCEPTED (the payload was
      // valid + source/origin-bound); only the mutation is skipped.
      if (focusedId() === paneId) {
        return { routed: true, paneId, accepted: true, reason: "accepted:non-heartbeat" };
      }
      // OVERLAY COMPOSITION: if the layout overlay is currently open for a
      // DIFFERENT pane, dismiss it (focus moved away from the overlay's source).
      // If it's open for THIS pane (the activate source), no-op — the overlay
      // stays anchored (consistent with the overlay's existing same-pane
      // re-anchor idempotency). (The overlay does not auto-dismiss on arbitrary
      // focus changes; activate is the explicit signal that focus moved INTO a
      // pane, which is the right time to dismiss an overlay anchored elsewhere.)
      const overlaySrc = overlaySourcePaneId();
      if (overlaySrc !== null && overlaySrc !== paneId) {
        hostOps()?.closeLayoutOverlay?.();
      }
      hostOps()?.focusPane?.(paneId);
      return { routed: true, paneId, accepted: true, reason: "accepted:non-heartbeat" };
    }
    default:
      return { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" };
  }
}

/** Store an accepted heartbeat's Survival (connId/src optional — mock stand-in). */
function applyAccepted(
  paneId: string,
  d: Partial<PaneToHost>,
  mountTs: number,
  nonce: string,
  uptime: number,
): void {
  if (d.type !== "heartbeat") return;
  const s: Survival = {
    mountTs,
    nonce,
    uptime,
    connId: d.connId ?? null,
    src: d.src ?? "",
    lastSeen: Date.now(),
  };
  survivalMap.set(paneId, s);
  if (!baselineMap.has(paneId)) {
    baselineMap.set(paneId, { mountTs: s.mountTs, nonce: s.nonce, connId: s.connId });
  }
}

function onMessage(ev: MessageEvent): void {
  routeMessage(ev.source as Window | null, ev.origin, ev.data);
}

if (typeof window !== "undefined") {
  window.addEventListener("message", onMessage);
}

// id → contentWindow reverse map (populated by the controller, used for
// host→pane focus/blur + handshake delivery). Kept here next to the forward map.
const cwById = new Map<string, Window>();
export function bindContentWindow(id: string, cw: Window): void {
  cwById.set(id, cw);
  sourceMap.set(cw, id);
}
export function lookupContentWindow(id: string): Window | null {
  return cwById.get(id) ?? null;
}
export function unbindContentWindow(id: string): void {
  cwById.delete(id);
}
