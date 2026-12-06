import { expect, type Frame, type Page } from "@playwright/test";

// Bridge wrappers. window.__host is installed by HostController in the BROWSER.
// Each page.evaluate runs in the browser context, so it MUST inline the
// __host lookup — it cannot close over any Node-side helper (closures are not
// transferred across the Playwright boundary). Return values are serialized.

export interface Survival {
  mountTs: number;
  nonce: string;
  uptime: number;
  connId: number | null;
  src: string;
  lastSeen: number;
}
export interface Baseline {
  mountTs: number;
  nonce: string;
  connId: number | null;
}

export async function panes(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { panes(): string[] } }).__host;
    return h ? h.panes() : [];
  });
}

// ---- multi-workspace bridge helpers (window.__host, DEV-only) --------------
// The workspace model: N workspaces, each its own Dockview tree. Switching is
// CSS-visibility-only (survival-safe — no iframe reloads). These drive the
// model programmatically for the workspace-switch survival gate + shell tests.

export async function workspaces(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { workspaces(): string[] } }).__host;
    return h ? h.workspaces() : [];
  });
}

export async function activeWorkspace(page: Page): Promise<string | null> {
  const r = await page.evaluate(() => {
    const h = (window as unknown as { __host?: { activeWorkspace(): string | null } }).__host;
    return h ? h.activeWorkspace() : null;
  });
  return r ?? null;
}

export async function setActiveWorkspace(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { setActiveWorkspace(i: string): void } }).__host;
    h?.setActiveWorkspace(id);
  }, id);
}

export async function addWorkspace(page: Page, name?: string): Promise<string | null> {
  const r = await page.evaluate((name) => {
    const h = (window as unknown as { __host?: { addWorkspace(n?: string): string } }).__host;
    return h ? h.addWorkspace(name) : null;
  }, name);
  return r ?? null;
}

export async function closeWorkspace(page: Page, id: string): Promise<boolean> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { closeWorkspace(i: string): boolean } }).__host;
    return h ? h.closeWorkspace(id) : false;
  }, id);
}

// Rename a workspace (idempotent no-op on empty name). Survival-safe: the store
// mutates only the name field, preserving the Workspace object's referential
// identity (no iframe reload). Mirrors the production path the UI's inline edit
// uses, so a round-trip test drives the exact rename code.
export async function renameWorkspace(page: Page, id: string, name: string): Promise<void> {
  await page.evaluate(({ id, name }) => {
    const h = (window as unknown as { __host?: { renameWorkspace(i: string, n: string): void } }).__host;
    h?.renameWorkspace(id, name);
  }, { id, name });
}

// Read the live workspace name (for asserting a rename landed / round-tripped).
export async function workspaceName(page: Page, id: string): Promise<string | null> {
  const r = await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { workspaceName(i: string): string } }).__host;
    return h ? h.workspaceName(id) : null;
  }, id);
  return r ?? null;
}

// Read-only {url,label,route} snapshot per panel — used by the layout-persistence
// e2e to assert a restored layout round-trips with the correct urls/labels, and
// by the route-survival e2e to assert a captured route persists across reload.
export interface PaneParam {
  id: string;
  url: string;
  label: string;
  route?: string;
}
export async function paneParams(page: Page): Promise<PaneParam[]> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { paneParams(): PaneParam[] } }).__host;
    return h ? h.paneParams() : [];
  });
}

// Read-only full-layout serialization (api.toJSON). The persistence negative
// control captures a real layout via this, poisons one url, and writes it back.
export async function serialize(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { serialize(): unknown } }).__host;
    return (h ? h.serialize() : {}) as Record<string, unknown>;
  });
}

// ---- document-liveness protocol probes (heartbeat-protocol e2e) ------------
// These drive the DEV-only window.__host bridge (absent in prod builds). The
// scratch-pane surface is a self-contained mini-pane with NO real heartbeat
// stream, so protocol-logic assertions are deterministic (no interleaving).

export type LivenessState = "alive" | "reloaded" | "no-signal";

export type RouteReason =
  | "ignored-non-pane-to-host"
  | "rejected:unknown-source"
  | "rejected:origin-mismatch"
  | "rejected:stale-nonce"
  | "accepted:first-after-load"
  | "accepted:reload"
  | "accepted:stable"
  | "accepted:non-heartbeat";

export interface RouteResult {
  routed: boolean;
  paneId: string | null;
  accepted: boolean;
  reason: RouteReason;
}

/** Liveness state of a real pane (drives the Q1-C indicator). */
export async function liveness(page: Page, id: string): Promise<LivenessState> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { liveness(i: string): LivenessState } }).__host;
    return h ? h.liveness(id) : "no-signal";
  }, id);
}

/** Create a scratch protocol pane (sentinel source + origin + pending load).
 *  The sentinel lives in-page; address it via the scratchId in protocolProbe. */
export async function protocolScratch(
  page: Page,
  id: string,
  origin: string,
): Promise<void> {
  await page.evaluate(({ id, origin }) => {
    const h = (window as unknown as { __host?: { protocolScratch(i: string, o: string): void } }).__host;
    h?.protocolScratch(id, origin);
  }, { id, origin });
}

/** Route a synthetic message through the REAL router. `scratchId` resolves to
 *  the scratch pane's in-page sentinel source; pass null for an unknown source
 *  (wrong-window rejection). Returns the verdict. */
export async function protocolProbe(
  page: Page,
  args: { scratchId: string | null; origin: string; payload: unknown },
): Promise<RouteResult> {
  return page.evaluate(({ scratchId, origin, payload }) => {
    const h = (window as unknown as { __host?: { protocolProbe(a: { scratchId: string | null; origin: string; payload: unknown }): RouteResult } }).__host;
    return h
      ? h.protocolProbe({ scratchId, origin, payload })
      : { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" as RouteReason };
  }, args);
}

/** Liveness state of a scratch protocol pane. */
export async function protocolLiveness(page: Page, id: string): Promise<LivenessState> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { protocolLiveness(i: string): LivenessState } }).__host;
    return h ? h.protocolLiveness(id) : "no-signal";
  }, id);
}

/** Mark a pending load on a scratch/real pane (forces re-establish identity). */
export async function protocolNoteLoad(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { protocolNoteLoad(i: string): void } }).__host;
    h?.protocolNoteLoad(id);
  }, id);
}

/** Issue a handshake for a scratch/real pane (stores the issued challenge nonce
 *  the host will verify the first post-load heartbeat against). */
export async function protocolHandshake(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { sendHandshake(i: string): void } }).__host;
    h?.sendHandshake(id);
  }, id);
}

/** Read the challenge nonce the host issued for a pane's current pending load. */
export async function expectedNonce(page: Page, id: string): Promise<string | null> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { expectedNonce(i: string): string | null } }).__host;
    return h ? h.expectedNonce(id) : null;
  }, id);
}

/** Dispose a scratch protocol pane (clears its protocol state). */
export async function protocolDispose(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { protocolDispose(i: string): void } }).__host;
    h?.protocolDispose(id);
  }, id);
}

// ---- route-emission probe (route-message capture) --------------------------
// Synthesize a pane→host message through the REAL routeMessage router with a
// real pane's contentWindow as source. Used to drive a route change into a pane
// exactly as the real SPA's heartbeat-loop emission would (the route variant
// {type:"route",route} is source-bound like title, so any origin passes).

/** Route a synthetic message through the real router using a real pane's
 *  contentWindow as the source. Returns the router verdict. */
export async function probePaneMessage(
  page: Page,
  args: { sourcePaneId: string; origin: string; payload: unknown },
): Promise<RouteResult> {
  return page.evaluate(({ sourcePaneId, origin, payload }) => {
    const h = (window as unknown as { __host?: { probeHeartbeat(a: { sourcePaneId: string | null; origin: string; payload: unknown }): RouteResult } }).__host;
    return h
      ? h.probeHeartbeat({ sourcePaneId, origin, payload })
      : { routed: false, paneId: null, accepted: false, reason: "ignored-non-pane-to-host" as RouteReason };
  }, args);
}

// ---- P1 session-attention probes -------------------------------------------
// Drive a {type:"status"} message through the REAL routeMessage router (source-
// bound to a real pane's contentWindow — same path the SPA's statusEmitter
// uses) and read back the per-pane status + the active-workspace needs-you
// aggregate. The bridge is DEV-only; these run under the dev:host webServer.

export interface PaneStatus {
  dir: string;
  session: string;
  title: string;
  attention: "none" | "needs_reply" | "needs_permission";
  activity: "running" | "idle" | "done_unread" | "error" | "unknown";
  following: boolean;
  /** TAB-PAIRS per-pane aggregates (non-negative integers). */
  runningCount: number;
  unreadCount: number;
}

/** Post a {type:"status"} message from a pane (source-bound) through the real
 *  router, exactly as the SPA's statusEmitter would. Returns the verdict. */
export async function probeStatus(
  page: Page,
  args: { sourcePaneId: string; origin: string; payload: unknown },
): Promise<RouteResult> {
  return probePaneMessage(page, args);
}

/** Last-reported P1 status for a pane (source-bound; null until the first
 *  status lands). */
export async function status(page: Page, id: string): Promise<PaneStatus | null> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { status(i: string): PaneStatus | null } }).__host;
    return h ? h.status(id) : null;
  }, id);
}

/** Active-workspace needs-you aggregate (panes whose attention is
 *  needs_permission or needs_reply). Drives the workspace badge. */
export async function needsYou(page: Page): Promise<number> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { needsYou(): number } }).__host;
    return h ? h.needsYou() : 0;
  });
}

/** PER-WORKSPACE needs-you count (ALL workspaces, not just active). Drives the
 *  per-tab badge. Counts a workspace's panes whose attention is needs_permission
 *  or needs_reply. 0 for an unknown/empty workspace. */
export async function needsYouFor(page: Page, wsId: string): Promise<number> {
  const r = await page.evaluate((wsId) => {
    const h = (window as unknown as { __host?: { needsYouFor(w: string): number } }).__host;
    return h ? h.needsYouFor(wsId) : 0;
  }, wsId);
  return r ?? 0;
}

// ---- P3 NEXT hero button probes --------------------------------------------
// Inspect the ranking without acting (nextTarget), trigger the action (next),
// and read the host-latched firstNeedsYouAt tiebreak. next/nextTarget route
// through attentionNext.ts (the SAME production path the tabstrip's NEXT button
// uses — the button moved out of the deleted statusbar into the tabstrip).

export interface NeedyCandidate {
  paneId: string;
  wsId: string;
  attention: string;
  firstNeedsYouAt: number;
}

/** The highest-priority needy pane system-wide (null when none). Read-only. */
export async function nextTarget(page: Page): Promise<NeedyCandidate | null> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { nextTarget(): NeedyCandidate | null } }).__host;
    return h ? h.nextTarget() : null;
  });
}

/** Trigger the NEXT hero button action (rank → cross-ws → restore-from-tray →
 *  keyboard-rule → focus) through the production attentionNext path. */
export async function next(page: Page): Promise<void> {
  await page.evaluate(() => {
    const h = (window as unknown as { __host?: { next(): void } }).__host;
    h?.next();
  });
}

/** The host-latched timestamp when the pane transitioned into its current
 *  needs-you state (null when not currently needs-you / never latched). */
export async function firstNeedsYouAt(page: Page, id: string): Promise<number | null> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { firstNeedsYouAt(i: string): number | null } }).__host;
    return h ? h.firstNeedsYouAt(id) : null;
  }, id);
}

// ---- URL hash state (per-tab URL source-of-truth) --------------------------

/** The raw location.hash string ("" when none). */
export async function rawHash(page: Page): Promise<string> {
  return page.evaluate(() => window.location.hash);
}

/** Decode the `#state=<encoded>` URL hash into the PersistedState JSON object,
 *  or null when there is no hash / it is malformed. */
export async function readHashState(page: Page): Promise<unknown> {
  return page.evaluate(() => {
    const hash = window.location.hash;
    if (!hash || !hash.startsWith("#state=")) return null;
    try {
      return JSON.parse(decodeURIComponent(hash.slice("#state=".length)));
    } catch {
      return null;
    }
  });
}

/** Wait until location.hash starts with `#state=` (the debounced save has
 *  written it). Throws after timeoutMs. */
export async function waitForHashState(page: Page, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const has = await page.evaluate(() => window.location.hash.startsWith("#state="));
    if (has) return;
    await page.waitForTimeout(80);
  }
  throw new Error(`location.hash never acquired a #state= within ${timeoutMs}ms`);
}

/** Wait until the decoded #state= hash contains `substring` (the debounced save
 *  has flushed the NEW content). Use this (not waitForHashState) when the hash
 *  already exists from a prior save and you need to wait for an UPDATE. */
export async function waitForHashContent(page: Page, substring: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const json = await readHashState(page);
    if (json !== null && JSON.stringify(json).includes(substring)) return;
    await page.waitForTimeout(80);
  }
  throw new Error(`location.hash never contained "${substring}" within ${timeoutMs}ms`);
}

export async function focused(page: Page): Promise<string | null> {
  const r = await page.evaluate(() => {
    const h = (window as unknown as { __host?: { focused(): string | null } }).__host;
    return h ? h.focused() : null;
  });
  return r ?? null;
}
export async function trayIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { trayIds(): string[] } }).__host;
    return h ? h.trayIds() : [];
  });
}
export async function gridPaneCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { gridPaneCount(): number } }).__host;
    return h ? h.gridPaneCount() : 0;
  });
}
export async function isMaximized(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { isMaximized(): boolean } }).__host;
    return h ? h.isMaximized() : false;
  });
}
export async function connected(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { connected(): boolean } }).__host;
    return h ? h.connected() : false;
  });
}

export async function survival(page: Page, id: string): Promise<Survival | null> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { survival(i: string): Survival | null } }).__host;
    return h ? h.survival(id) : null;
  }, id);
}
export async function baseline(page: Page, id: string): Promise<Baseline | null> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { baseline(i: string): Baseline | null } }).__host;
    return h ? h.baseline(id) : null;
  }, id);
}
export async function resetBaseline(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { resetBaseline(i: string): void } }).__host;
    h?.resetBaseline(id);
  }, id);
}
export async function groupBox(
  page: Page,
  id: string,
): Promise<{ left: number; top: number; width: number; height: number } | null> {
  return page.evaluate((id) => {
    const h = (window as unknown as { __host?: { groupBox(i: string): { left: number; top: number; width: number; height: number } | null } }).__host;
    return h ? h.groupBox(id) : null;
  }, id);
}

export async function split(page: Page, id: string, dir: "right" | "down"): Promise<string | null> {
  const r = await page.evaluate(({ id, dir }) => {
    const h = (window as unknown as { __host?: { split(i: string, d: "right" | "down"): string | null } }).__host;
    return h ? h.split(id, dir) : null;
  }, { id, dir });
  return r ?? null;
}

/** Wait until every pane's geometry animation has finished: no active CSS
 *  animations on any `.dv-render-overlay` / `.pane` AND no residual inline
 *  FLIP styles (the deferred-reflow PIN / transform / transition that
 *  layoutAnimation.ts sets). The inline-style poll is load-bearing: during
 *  the FLIP's hold-until-stable phase a pane carries `transition: none` (no
 *  running animation!) while still pinned/transformed — an animations-only
 *  poll false-passes in that window and would read stale geometry. Model
 *  reads (groupBox → group.api.boundingBox) are NOT affected (they read the
 *  Dockview model, not the animated DOM). */
export async function waitForLayoutSettled(page: Page, timeoutMs = 5000): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          let n = 0;
          for (const el of document.querySelectorAll(
            ".dv-render-overlay, .dv-render-overlay .pane",
          )) {
            n += el.getAnimations().length;
          }
          for (const el of document.querySelectorAll<HTMLElement>(".dv-render-overlay .pane")) {
            if (el.style.width || el.style.height || el.style.transform || el.style.transition) {
              n++;
            }
          }
          return n;
        }),
      { timeout: timeoutMs },
    )
    .toBe(0);
}

export async function swap(page: Page, a: string, b: string): Promise<void> {
  await page.evaluate(({ a, b }) => {
    const h = (window as unknown as { __host?: { swap(x: string, y: string): void } }).__host;
    h?.swap(a, b);
  }, { a, b });
}
export async function closePane(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { closePane(i: string): void } }).__host;
    h?.closePane(id);
  }, id);
}
export async function focusPane(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { focus(i: string): void } }).__host;
    h?.focus(id);
  }, id);
}
// tabs=panes model: rename a pane's label inline (survival-safe: updateParameters,
// no iframe reload). Drives the SAME production HostOps path the Tabstrip's inline
// edit uses (hostOps().renamePane). Returns nothing; assert via paneParams().
export async function renamePane(page: Page, paneId: string, label: string): Promise<void> {
  await page.evaluate(({ paneId, label }) => {
    const h = (window as unknown as { __host?: { renamePane(p: string, l: string): void } }).__host;
    h?.renamePane(paneId, label);
  }, { paneId, label });
}
export async function maximize(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { maximize(i: string): void } }).__host;
    h?.maximize(id);
  }, id);
}
export async function exitMaximized(page: Page): Promise<void> {
  await page.evaluate(() => {
    const h = (window as unknown as { __host?: { exitMaximized(): void } }).__host;
    h?.exitMaximized();
  });
}
export async function collapse(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { collapse(i: string): void } }).__host;
    h?.collapse(id);
  }, id);
}
export async function restore(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { restore(i: string): void } }).__host;
    h?.restore(id);
  }, id);
}
// Add a server to the runtime catalog + open a pane for it in the ACTIVE
// workspace (returns the new pane id, or null when isFleetEntry rejects).
export async function addServer(page: Page, url: string, label: string): Promise<string | null> {
  const r = await page.evaluate(({ url, label }) => {
    const h = (window as unknown as { __host?: { addServer(u: string, l: string): string | null } }).__host;
    return h ? h.addServer(url, label) : null;
  }, { url, label });
  return r ?? null;
}

// P4 decision #3: deterministic add-server with an OUTCOME. Returns the outcome
// {kind: "already-open"|"opened"|"added", paneId, label} or null on rejection.
// Drives the SAME production path the AddServer popover uses.
export interface AddServerOutcomeVm {
  kind: "already-open" | "opened" | "added";
  paneId: string;
  label: string;
}
export async function addServerWithOutcome(
  page: Page,
  url: string,
  label: string,
): Promise<AddServerOutcomeVm | null> {
  const r = await page.evaluate(({ url, label }) => {
    const h = (window as unknown as { __host?: { addServerWithOutcome(u: string, l: string): AddServerOutcomeVm | null } }).__host;
    return h ? h.addServerWithOutcome(url, label) : null;
  }, { url, label });
  return r ?? null;
}

// P4 decision #7: resolve BOTH the pane AND its owning workspace for a serverId
// (cross-workspace selection). Returns {workspaceId, paneId} or null.
export async function resolveTabTarget(
  page: Page,
  serverId: string,
): Promise<{ workspaceId: string; paneId: string } | null> {
  const r = await page.evaluate((serverId) => {
    const h = (window as unknown as { __host?: { resolveTabTarget(s: string): { workspaceId: string; paneId: string } | null } }).__host;
    return h ? h.resolveTabTarget(serverId) : null;
  }, serverId);
  return r ?? null;
}

// P4 decision #7: read the workspace id that owns a given pane (cross-ws e2e).
export async function workspaceOfPane(page: Page, paneId: string): Promise<string | null> {
  const r = await page.evaluate((paneId) => {
    const h = (window as unknown as { __host?: { workspaceOfPane(p: string): string | null } }).__host;
    return h ? h.workspaceOfPane(paneId) : null;
  }, paneId);
  return r ?? null;
}
// Remove a server (by url) from the runtime catalog + close its panes in the
// ACTIVE workspace. Returns true when applied; false when refused.
export async function removeServer(page: Page, url: string): Promise<boolean> {
  return page.evaluate((url) => {
    const h = (window as unknown as { __host?: { removeServer(u: string): boolean } }).__host;
    return h ? h.removeServer(url) : false;
  }, url);
}
// P4 reverse-nav: drive a select through the production HostOps path
// (hostOps().selectTarget). Posts {type:'vh-host-select',dir,session} to the
// pane's contentWindow; the mock stand-in re-emits {type:'route',route} as the
// round-trip signal (the real SPA's heartbeat loop does the same after its
// SPA-internal setSelectedId/switchProject).
export async function selectTarget(
  page: Page,
  paneId: string,
  dir: string,
  session: string,
): Promise<void> {
  await page.evaluate(({ paneId, dir, session }) => {
    const h = (window as unknown as { __host?: { selectTarget(p: string, d: string, s: string): void } }).__host;
    h?.selectTarget(paneId, dir, session);
  }, { paneId, dir, session });
}

// Tail/follow control: drive a force-follow through the production HostOps path
// (hostOps().setTail). Posts {type:'vh-host-tail',following:true} to the pane's
// contentWindow; the mock stand-in flips its modeled tail state + re-emits
// {type:"status",following} as the round-trip signal (the real SPA's
// statusEmitter does the same after its jumpToLatest). The SPA dispatches only
// the true path (read-first verdict: force-unfollow is not durably
// expressible).
export async function setTail(
  page: Page,
  paneId: string,
  following: boolean,
): Promise<void> {
  await page.evaluate(({ paneId, following }) => {
    const h = (window as unknown as { __host?: { setTail(p: string, f: boolean): void } }).__host;
    h?.setTail(paneId, following);
  }, { paneId, following });
}

// ---- P4 attention-target registry (flat tabstrip) --------------------------
// Drive the registry programmatically for the flat-tabstrip e2e (caps/age/visit/
// dedup/honest-status assertions). These route through the SAME production
// targetRegistry module the Tabstrip + selectTarget/updateRoute use. The bridge
// is DEV-only (absent in prod — the preview-e2e asserts __host=0).

export interface TargetVm {
  serverId: string;
  dir: string;
  session: string;
  title: string;
  titleSource: "fallback" | "session";
  lastVisitedAt: number;
  pinned: boolean;
  live: boolean;
  liveStatus: { attention: string; activity: string; title: string } | null;
}

/** Read-only snapshot of the registry records (most-recent-first). */
export async function targets(page: Page): Promise<TargetVm[]> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { targets(): TargetVm[] } }).__host;
    return h ? h.targets() : [];
  });
}

/** Count of registry records (convenience for cap assertions). */
export async function targetCount(page: Page): Promise<number> {
  const list = await targets(page);
  return list.length;
}

/** Upsert a target as a visited tab (production visit() path). */
export async function visitTarget(
  page: Page,
  serverId: string,
  dir: string,
  session: string,
  title?: string,
): Promise<void> {
  await page.evaluate(({ serverId, dir, session, title }) => {
    const h = (window as unknown as { __host?: { visitTarget(s: string, d: string, t: string, n?: string): void } }).__host;
    h?.visitTarget(serverId, dir, session, title);
  }, { serverId, dir, session, title });
}

/** Remove a record (dismiss). Idempotent. */
export async function dismissTarget(
  page: Page,
  serverId: string,
  dir: string,
  session: string,
): Promise<void> {
  await page.evaluate(({ serverId, dir, session }) => {
    const h = (window as unknown as { __host?: { dismissTarget(s: string, d: string, t: string): void } }).__host;
    h?.dismissTarget(serverId, dir, session);
  }, { serverId, dir, session });
}

/** Pin a record. Returns true on success, false on cap-refusal. */
export async function pinTarget(
  page: Page,
  serverId: string,
  dir: string,
  session: string,
): Promise<boolean> {
  return page.evaluate(({ serverId, dir, session }) => {
    const h = (window as unknown as { __host?: { pinTarget(s: string, d: string, t: string): boolean } }).__host;
    return h ? h.pinTarget(serverId, dir, session) : false;
  }, { serverId, dir, session });
}

/** Unpin a record. */
export async function unpinTarget(
  page: Page,
  serverId: string,
  dir: string,
  session: string,
): Promise<void> {
  await page.evaluate(({ serverId, dir, session }) => {
    const h = (window as unknown as { __host?: { unpinTarget(s: string, d: string, t: string): void } }).__host;
    h?.unpinTarget(serverId, dir, session);
  }, { serverId, dir, session });
}

/** The currently-active target (the highlighted tab), or null. */
export async function activeTarget(
  page: Page,
): Promise<{ serverId: string; dir: string; session: string } | null> {
  return page.evaluate(() => {
    const h = (window as unknown as { __host?: { activeTarget(): { serverId: string; dir: string; session: string } | null } }).__host;
    return h ? h.activeTarget() : null;
  });
}

/** Resolve the pane bound to a serverId (the Tabstrip's tab-click resolver). */
export async function findPaneForServer(page: Page, serverId: string): Promise<string | null> {
  const r = await page.evaluate((serverId) => {
    const h = (window as unknown as { __host?: { findPaneForServer(s: string): string | null } }).__host;
    return h ? h.findPaneForServer(serverId) : null;
  }, serverId);
  return r ?? null;
}

/** Drive a tab select through the production path (findPaneForServer →
 *  hostOps().selectTarget). Returns true when a select was issued. */
export async function selectTab(
  page: Page,
  serverId: string,
  dir: string,
  session: string,
): Promise<boolean> {
  return page.evaluate(({ serverId, dir, session }) => {
    const h = (window as unknown as { __host?: { selectTab(s: string, d: string, t: string): boolean } }).__host;
    return h ? h.selectTab(serverId, dir, session) : false;
  }, { serverId, dir, session });
}

/** TEST-ONLY: backdate a record's lastVisitedAt by `daysAgo` days so age-
 *  retirement (7-day eviction of unpinned records) is exercisable in a fast
 *  e2e. Persists (cold-load retirement test reads it on reload). DEV-only. */
export async function backdateTarget(
  page: Page,
  serverId: string,
  dir: string,
  session: string,
  daysAgo: number,
): Promise<void> {
  await page.evaluate(({ serverId, dir, session, daysAgo }) => {
    const h = (window as unknown as { __host?: { _backdateTarget(s: string, d: string, t: string, n: number): void } }).__host;
    h?._backdateTarget(serverId, dir, session, daysAgo);
  }, { serverId, dir, session, daysAgo });
}

/** Storage key target-registry persistence writes (must match
 *  src/dockview/targetRegistry.ts). */
export const TARGETS_STORAGE_KEY = "vh-host:targets:v1";

/** Wait until the registry holds exactly `count` records (polls the bridge).
 *  Useful after a mutation that triggers a debounced save + cap enforcement. */
export async function waitForTargetCount(
  page: Page,
  count: number,
  timeoutMs = 4000,
): Promise<void> {
  await expect.poll(async () => targetCount(page), { timeout: timeoutMs }).toBe(count);
}
// DEV-only test arrangement: dock `a` into `b`'s group as a tab. No shell op
// creates a tabbed group, so this is the only deterministic way to reach
// swap()'s same-group branch in e2e. Uses the survival-safe moveTo primitive.
export async function dockAsTab(page: Page, a: string, b: string): Promise<void> {
  await page.evaluate(({ a, b }) => {
    const h = (window as unknown as { __host?: { dockAsTab(x: string, y: string): void } }).__host;
    h?.dockAsTab(a, b);
  }, { a, b });
}
// Read-only: are `a` and `b` currently in the same Dockview group?
export async function sameGroup(page: Page, a: string, b: string): Promise<boolean> {
  return page.evaluate(({ a, b }) => {
    const h = (window as unknown as { __host?: { sameGroup(x: string, y: string): boolean } }).__host;
    return h ? h.sameGroup(a, b) : false;
  }, { a, b });
}
// ---- i3 layout-mode + directional ops (window.__host, DEV-only) ------------
// Phase 1 i3 host-shell: drive the layout-mode switch + directional focus/move
// through the SAME production HostOps path the DEV bridge + the layout overlay
// use (hostOps().setLayoutMode / focusDirection / moveDirection). The statusbar
// cluster that also used these was removed with the statusbar; also expose the
// group/orientation inspection hooks the modes e2e asserts on.

export type LayoutMode = "split-h" | "split-v" | "tabbed" | "stacked";
export type FocusDir = "left" | "right" | "up" | "down";

/** Set the i3 layout mode for the focused pane's group (tabbed/stacked flip
 *  header position; split-h/split-v break a multi-panel group out). Bridges
 *  hostOps().setLayoutMode — the SAME path the statusbar cluster uses. */
export async function setLayoutModeBridge(page: Page, paneId: string, mode: LayoutMode): Promise<void> {
  await page.evaluate(({ paneId, mode }) => {
    const h = (window as unknown as { __host?: { setLayoutMode(p: string, m: LayoutMode): void } }).__host;
    h?.setLayoutMode(paneId, mode);
  }, { paneId, mode });
}

/** Focus the nearest pane in a cardinal direction (Alt+Arrow path). */
export async function focusDirection(page: Page, paneId: string, dir: FocusDir): Promise<void> {
  await page.evaluate(({ paneId, dir }) => {
    const h = (window as unknown as { __host?: { focusDirection(p: string, d: FocusDir): void } }).__host;
    h?.focusDirection(paneId, dir);
  }, { paneId, dir });
}

/** Swap the focused pane with the nearest pane in a cardinal direction (Alt+Shift+Arrow). */
export async function moveDirection(page: Page, paneId: string, dir: FocusDir): Promise<void> {
  await page.evaluate(({ paneId, dir }) => {
    const h = (window as unknown as { __host?: { moveDirection(p: string, d: FocusDir): void } }).__host;
    h?.moveDirection(paneId, dir);
  }, { paneId, dir });
}

// ---- layout overlay (gesture / DEV-bridge fallback) -------------------------
// Drive the overlay through the SAME production HostOps path the host-gesture
// router uses (hostOps().openLayoutOverlay / closeLayoutOverlay / overlaySplit /
// overlaySwap / overlaySwapTargets), plus read the overlay source signal. The
// statusbar Layout button that also opened the overlay was removed with the
// statusbar; the overlay is gesture + DEV-bridge triggered now. The host-gesture
// MESSAGE itself is probed via probePaneMessage (it routes any payload through
// the real routeMessage — the security e2e uses it).

/** The overlay's current source pane id (null when closed). */
export async function overlaySource(page: Page): Promise<string | null> {
  const r = await page.evaluate(() => {
    const h = (window as unknown as { __host?: { overlaySource(): string | null } }).__host;
    return h ? h.overlaySource() : null;
  });
  return r ?? null;
}

/** Open the layout overlay anchored to `paneId` (production HostOps path). */
export async function openLayoutOverlay(page: Page, paneId: string): Promise<void> {
  await page.evaluate((paneId) => {
    const h = (window as unknown as { __host?: { openLayoutOverlay(p: string): void } }).__host;
    h?.openLayoutOverlay(paneId);
  }, paneId);
}

/** Close the layout overlay (production HostOps path). */
export async function closeLayoutOverlay(page: Page): Promise<void> {
  await page.evaluate(() => {
    const h = (window as unknown as { __host?: { closeLayoutOverlay(): void } }).__host;
    h?.closeLayoutOverlay();
  });
}

/** Cardinal split direction for the overlay arrows. */
export type OverlaySplitDir = "above" | "right" | "below" | "left";

/** Split the overlay's source pane in a cardinal direction (overlay arrow path).
 *  Returns the new pane id, or null. Auto-closes the overlay. */
export async function overlaySplit(
  page: Page,
  paneId: string,
  dir: OverlaySplitDir,
): Promise<string | null> {
  const r = await page.evaluate(({ paneId, dir }) => {
    const h = (window as unknown as { __host?: { overlaySplit(p: string, d: OverlaySplitDir): string | null } }).__host;
    return h ? h.overlaySplit(paneId, dir) : null;
  }, { paneId, dir });
  return r ?? null;
}

/** Swap the overlay's source pane with its nearest neighbor in a cardinal
 *  direction (overlay arrow path, Swap mode). Survival-safe live-tree exchange
 *  (both iframes stay mounted). Returns the swapped-with pane id, or null when
 *  not applicable (no swappable neighbor / source not swap-eligible). Auto-
 *  closes + source stays active. */
export async function overlaySwap(
  page: Page,
  paneId: string,
  dir: OverlaySplitDir,
): Promise<string | null> {
  const r = await page.evaluate(({ paneId, dir }) => {
    const h = (window as unknown as { __host?: { overlaySwap(p: string, d: OverlaySplitDir): string | null } }).__host;
    return h ? h.overlaySwap(paneId, dir) : null;
  }, { paneId, dir });
  return r ?? null;
}

/** Read the swappable neighbor (if any) in each cardinal direction, for the
 *  overlay's Swap-mode arrow-enable computation. A null entry = no swappable
 *  neighbor in that direction (the overlay disables that arrow). */
export async function overlaySwapTargets(
  page: Page,
  paneId: string,
): Promise<Record<OverlaySplitDir, string | null>> {
  return page.evaluate((paneId) => {
    const h = (window as unknown as { __host?: { overlaySwapTargets(p: string): Record<OverlaySplitDir, string | null> } }).__host;
    return h
      ? h.overlaySwapTargets(paneId)
      : { above: null, right: null, below: null, left: null };
  }, paneId);
}

/** The focused pane's group info: {groupId, panelCount, headerPosition}. */
export async function groupOf(
  page: Page,
  paneId: string,
): Promise<{ groupId: string; panelCount: number; headerPosition: string } | null> {
  const r = await page.evaluate((paneId) => {
    const h = (window as unknown as { __host?: { groupOf(p: string): { groupId: string; panelCount: number; headerPosition: string } | null } }).__host;
    return h ? h.groupOf(paneId) : null;
  }, paneId);
  return r ?? null;
}

/** The grid root orientation ("HORIZONTAL" | "VERTICAL"). */
export async function rootOrientation(page: Page): Promise<string | null> {
  const r = await page.evaluate(() => {
    const h = (window as unknown as { __host?: { rootOrientation(): string } }).__host;
    return h ? h.rootOrientation() : null;
  });
  return r ?? null;
}

export async function naiveReload(page: Page, id: string): Promise<void> {
  await page.evaluate((id) => {
    const h = (window as unknown as { __host?: { naiveReload(i: string): void } }).__host;
    h?.naiveReload(id);
  }, id);
}
export async function jsonReswap(page: Page): Promise<void> {
  await page.evaluate(() => {
    const h = (window as unknown as { __host?: { jsonReswap(): void } }).__host;
    h?.jsonReswap();
  });
}

// ---- keyboard focus-mode bridge (window.__hostKbdFocus, DEV-only) ----------
// Drives the host-owned keyboard focus-mode (host-web/src/keyboardFocus.ts)
// programmatically for deterministic headless e2e. The real soft-keyboard
// OUTCOME is not-demonstrable headlessly; these hooks prove the MECHANISM.

export interface KbdFocusState {
  open: boolean;
  ownedWs: string | null;
}

/** Read the focus-mode state (open + owned workspace). */
export async function kbdFocusState(page: Page): Promise<KbdFocusState> {
  return page.evaluate(() => {
    const b = (window as unknown as { __hostKbdFocus?: { isOpen(): boolean; ownedWs(): string | null } }).__hostKbdFocus;
    return {
      open: b ? b.isOpen() : false,
      ownedWs: b ? b.ownedWs() : null,
    };
  });
}

/** Simulate keyboard-open at a given visible height (px). Bypasses the gate +
 *  heuristic so the mechanism is provable headlessly. Idempotent. */
export async function kbdFocusOpen(page: Page, visibleHeight: number): Promise<void> {
  await page.evaluate((h) => {
    const b = (window as unknown as { __hostKbdFocus?: { open(h: number): void } }).__hostKbdFocus;
    b?.open(h);
  }, visibleHeight);
}

/** Simulate keyboard-close. Restores the root + exits the owned maximize. */
export async function kbdFocusClose(page: Page): Promise<void> {
  await page.evaluate(() => {
    const b = (window as unknown as { __hostKbdFocus?: { close(): void } }).__hostKbdFocus;
    b?.close();
  });
}

/** Force the REAL detection path (heuristic + debounce) to run now. Used by the
 *  e2e to prove the listener fires open/close after a visualViewport change. */
export async function kbdFocusFlushDetection(page: Page): Promise<void> {
  await page.evaluate(() => {
    const b = (window as unknown as { __hostKbdFocus?: { flushDetection(): void } }).__hostKbdFocus;
    b?.flushDetection();
  });
}

/** Force the continuous re-apply path to run now (re-pin the root to the current
 *  visualViewport height + offsetTop). Proves the offset-compensation MATH on
 *  engines whose synthetic visualViewport event dispatch does not reach the
 *  addEventListener listener (firefox); the production event wiring is proven
 *  on chromium. No-op when the keyboard is closed. */
export async function kbdFocusReapplyGeometry(page: Page): Promise<void> {
  await page.evaluate(() => {
    const b = (window as unknown as { __hostKbdFocus?: { reapplyGeometry(): void } }).__hostKbdFocus;
    b?.reapplyGeometry();
  });
}

/** The focused pane's iframe element bounding box (null when none). */
export async function focusedIframeBox(
  page: Page,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return page.evaluate(async () => {
    const h = (window as unknown as {
      __host?: { focused(): string | null; getIframe(i: string): HTMLIFrameElement | null };
    }).__host;
    if (!h) return null;
    const id = h.focused();
    if (!id) return null;
    const f = h.getIframe(id);
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}

/** The host root (`.app`) client height — what keyboard focus-mode overrides. */
export async function appRootHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="host-app-root"]') as HTMLElement | null;
    return el ? el.clientHeight : 0;
  });
}

/** The host root (`.app`) inline transform — the offset-compensation value
 *  keyboard focus-mode pins to visualViewport.offsetTop while the keyboard is
 *  open ("" when no inline transform is set). */
export async function appRootTransform(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="host-app-root"]') as HTMLElement | null;
    return el ? el.style.transform : "";
  });
}

// ---- viewport-shape auto-transpose bridge (window.__hostViewport, DEV-only) --
// Drives host-web/src/viewportShape.ts (i3 Phase 2) programmatically for
// deterministic headless e2e. The real device-rotation OUTCOME is not
// demonstrable headlessly; these hooks prove the MECHANISM (shape classify →
// gridview transpose → identity-survival). The bridge is absent in prod
// (import.meta.env.DEV gate; the preview-e2e asserts __host*=0 in prod).

/** Storage key the auto-transpose toggle persists (must match
 *  src/viewportShape.ts). */
export const AUTOTRANSPOSE_STORAGE_KEY = "vh-host:autotranspose";

export type ViewportShape = "tall" | "wide" | "square";

/** Read the auto-transpose on/off toggle (default ON when absent). */
export async function viewportEnabled(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const b = (window as unknown as { __hostViewport?: { enabled(): boolean } }).__hostViewport;
    return b ? b.enabled() : true;
  });
}

/** Set the auto-transpose toggle (persists to localStorage). */
export async function setViewportEnabled(page: Page, on: boolean): Promise<void> {
  await page.evaluate((on) => {
    const b = (window as unknown as { __hostViewport?: { setEnabled(v: boolean): void } }).__hostViewport;
    b?.setEnabled(on);
  }, on);
}

/** ClassifyShape of the page's current window dimensions. */
export async function viewportShape(page: Page): Promise<ViewportShape> {
  return page.evaluate(() => {
    const b = (window as unknown as { __hostViewport?: { currentShape(): ViewportShape } }).__hostViewport;
    return b ? b.currentShape() : "square";
  });
}

/** The ACTIVE workspace's grid orientation via the CORRECTED gridview read
 *  (NOT the broken api.orientation path). null when there is no active api. */
export async function viewportOrientation(
  page: Page,
): Promise<"HORIZONTAL" | "VERTICAL" | null> {
  const r = await page.evaluate(() => {
    const b = (window as unknown as { __hostViewport?: { currentOrientation(): "HORIZONTAL" | "VERTICAL" | null } }).__hostViewport;
    return b ? b.currentOrientation() : null;
  });
  return r ?? null;
}

/** Flush any pending debounced evaluation + apply immediately. For tests that
 *  need a deterministic transpose without waiting for the debounce window. */
export async function viewportTransposeNow(page: Page): Promise<void> {
  await page.evaluate(() => {
    const b = (window as unknown as { __hostViewport?: { transposeNow(): void } }).__hostViewport;
    b?.transposeNow();
  });
}

/** Number of applyTranspose RUNS (the debounce-coalescing signal: N rapid resize
 *  events should produce exactly ONE run). */
export async function viewportEvalCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const b = (window as unknown as { __hostViewport?: { evalCount(): number } }).__hostViewport;
    return b ? b.evalCount() : 0;
  });
}

/** Number of ACTUAL orientation changes applied (flipCount). */
export async function viewportFlipCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const b = (window as unknown as { __hostViewport?: { flipCount(): number } }).__hostViewport;
    return b ? b.flipCount() : 0;
  });
}

/** Fire a synthetic window resize event (does NOT change dimensions — used by the
 *  debounce test to fire many events in one tick and prove they coalesce to one
 *  evaluation). */
export async function dispatchResize(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
}

/** Wait until two panes are side-by-side (HORIZONTAL: `b` is to the right of
 *  `a`, same row). Polls groupBox; throws after timeoutMs. Asserts the grid
 *  split axis is horizontal without depending on any bridge read. */
export async function waitForSideBySide(
  page: Page,
  a: string,
  b: string,
  timeoutMs = 4000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ga = await groupBox(page, a);
    const gb = await groupBox(page, b);
    if (ga && gb && gb.left > ga.left + ga.width * 0.4 && Math.abs(ga.top - gb.top) < 8) {
      return;
    }
    await page.waitForTimeout(80);
  }
  throw new Error(`panes ${a},${b} never settled side-by-side within ${timeoutMs}ms`);
}

/** Wait until two panes are stacked (VERTICAL: `b` is below `a`, same column).
 *  Polls groupBox; throws after timeoutMs. Asserts the grid split axis is
 *  vertical without depending on any bridge read. */
export async function waitForStacked(
  page: Page,
  a: string,
  b: string,
  timeoutMs = 4000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ga = await groupBox(page, a);
    const gb = await groupBox(page, b);
    if (ga && gb && gb.top > ga.top + ga.height * 0.4 && Math.abs(ga.left - gb.left) < 8) {
      return;
    }
    await page.waitForTimeout(80);
  }
  throw new Error(`panes ${a},${b} never settled stacked within ${timeoutMs}ms`);
}

// ---- waiting helpers -------------------------------------------------------

/** Wait until the pane has heartbeated AND its WS echo connection is up. */
export async function waitForReady(page: Page, id: string, timeoutMs = 15000): Promise<Survival> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await survival(page, id);
    if (s && s.connId != null && s.mountTs > 0) return s;
    await page.waitForTimeout(100);
  }
  throw new Error(`pane ${id} never heartbeated (connId) within ${timeoutMs}ms`);
}

/** Wait until a heartbeat arrives AFTER the given lastSeen timestamp. */
export async function waitForFreshHeartbeat(
  page: Page,
  id: string,
  afterSeen: number,
  timeoutMs = 8000,
): Promise<Survival> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await survival(page, id);
    if (s && s.lastSeen > afterSeen) return s;
    await page.waitForTimeout(80);
  }
  throw new Error(`pane ${id} never produced a fresh heartbeat after ${afterSeen} within ${timeoutMs}ms`);
}

// ---- assertions -----------------------------------------------------------

/** The pane identity SURVIVED: mountTs/nonce/connId unchanged, uptime climbing. */
export async function assertSurvived(page: Page, id: string, before: Survival, label: string): Promise<void> {
  const after = await waitForFreshHeartbeat(page, id, before.lastSeen);
  expect(after.mountTs, `${label}: mountTs unchanged (iframe not reloaded)`).toBe(before.mountTs);
  expect(after.nonce, `${label}: nonce unchanged (iframe not reloaded)`).toBe(before.nonce);
  expect(after.connId, `${label}: connId unchanged (WS not reconnected)`).toBe(before.connId);
  expect(after.uptime, `${label}: uptime climbing`).toBeGreaterThanOrEqual(before.uptime);
}

/** The pane RELOADED: identity changed (mountTs/nonce/connId differ). */
export async function assertReloaded(page: Page, id: string, before: Survival, label: string): Promise<void> {
  const after = await waitForFreshHeartbeat(page, id, before.lastSeen, 10000);
  const reloaded =
    after.mountTs !== before.mountTs ||
    after.nonce !== before.nonce ||
    after.connId !== before.connId;
  expect(reloaded, `${label}: iframe RELOADED (identity changed)`).toBe(true);
}

/** Load the host SPA and wait for the initial panes to be live. */
export async function loadHost(page: Page): Promise<string[]> {
  await page.goto("/");
  await expect.poll(async () => connected(page), { timeout: 20000 }).toBe(true);
  const ids = await panes(page);
  expect(ids.length, "seeded panes present").toBeGreaterThanOrEqual(2);
  for (const id of ids) await waitForReady(page, id);
  return ids;
}

// ---- shared UI helpers (mock-origin urls + tabstrip popover flows) -----------
// Deduplicated from the per-spec copies (settings / server-mgmt /
// viewport-shape). Pure: no state survives a call — safe for the serial suite.

/** The mock content-page origin (served on :5174 by the e2e webServer). Adding
 *  a server that points here (with distinct ?server=&view= params) loads a
 *  real heartbeating iframe, so "connected" stays true and the pane is
 *  genuinely live — not just a label. */
export const MOCK_ORIGIN = "http://127.0.0.1:5174";

/** A mock server url with distinct ?server=&view= params (one per `server`). */
export function serverUrl(server: string): string {
  const q = new URLSearchParams({ server, view: "chat" });
  return `${MOCK_ORIGIN}/?${q.toString()}`;
}

/** Open the add-server form via the REAL strip affordance — the merged "+"
 *  AddMenu popover (data-testid="ws-add" → add-menu-popover → the embedded
 *  "Connect server…" section). The strip's old standalone AddServer trigger
 *  is gone (D3 chrome merge); the overlay AddServer (empty-active-workspace
 *  gate) keeps its own add-server-btn, which specs exercise directly where
 *  that surface is the point. */
export async function openAddServer(page: Page): Promise<void> {
  await page.locator('[data-testid="ws-add"]').click();
  await expect(page.locator('[data-testid="add-menu-popover"]')).toBeVisible();
  await expect(page.locator('[data-testid="add-server-url"]')).toBeVisible();
}

/** Fill + submit the add-server form via the REAL UI. */
export async function fillAndSubmit(page: Page, url: string, label: string): Promise<void> {
  await page.locator('[data-testid="add-server-url"]').fill(url);
  await page.locator('[data-testid="add-server-label"]').fill(label);
  await page.locator('[data-testid="add-server-submit"]').click();
}

/** Reduce the seeded grid to exactly TWO side-by-side panes (HORIZONTAL) for
 *  deterministic geometry, regardless of how many panes the mock fleet seeds.
 *  Closes every seeded pane except the first, then splits it right (the
 *  keeper's iframe survives the closes). Returns [keeper, newPane]. */
export async function twoPanes(page: Page): Promise<[string, string]> {
  const seeded = await panes(page);
  const keeper = seeded[0];
  for (const id of seeded.slice(1)) await closePane(page, id);
  await waitForReady(page, keeper);
  const other = await split(page, keeper, "right");
  expect(other, "split created a second pane").toBeTruthy();
  await waitForReady(page, other!);
  return [keeper, other!];
}

// ---- layout-persistence helpers -------------------------------------------

/** Storage key persistence writes (must match src/dockview/layoutPersistence.ts).
 *  v3 = fractional grid trees (px blobs under the legacy v2 key migrate on
 *  read — the legacy const below is for the migration e2e). */
export const LAYOUT_STORAGE_KEY = "vh-host:layout:v3";
/** The superseded v2 key (px geometry) — read as a fallback on cold start and
 *  migrated in-memory to fractions; the first v3 write removes it. */
export const LEGACY_LAYOUT_STORAGE_KEY_V2 = "vh-host:layout:v2";

// ---- layout diag ring (kill/relaunch diagnostics, layoutDiag.ts) ------------

/** Storage key the diag ring persists at (must match
 *  src/dockview/layoutDiag.ts). Always-on in production — only the
 *  window.__hostLayoutDiag BRIDGE is DEV-gated. */
export const DIAG_STORAGE_KEY = "vh-host:layout:diag";

export interface DiagEvent {
  t: number;
  kind: string;
  [field: string]: unknown;
}

/** The diag ring via the DEV bridge (oldest→newest). */
export async function diagRing(page: Page): Promise<DiagEvent[]> {
  return page.evaluate(() => {
    const b = (window as unknown as { __hostLayoutDiag?: { ring(): unknown[] } })
      .__hostLayoutDiag;
    return (b ? b.ring() : []) as DiagEvent[];
  });
}

/** Read + decode the `#state=` URL hash in the page. Returns the raw encoded
 *  string (for stability comparison) + the parsed blob, or null when there is
 *  no hash / it is malformed. */
async function readHashBlob(
  page: Page,
): Promise<{ raw: string; parsed: unknown } | null> {
  return page.evaluate(() => {
    const raw = window.location.hash;
    if (!raw || !raw.startsWith("#state=")) return null;
    try {
      return { raw, parsed: JSON.parse(decodeURIComponent(raw.slice("#state=".length))) };
    } catch {
      return null;
    }
  });
}

/** QUIESCENT hash wait: poll until `accept(parsed)` is true AND the hash has
 *  been byte-STABLE for ≥700ms (> SAVE_DEBOUNCE_MS=450 + margin). Stability
 *  for longer than one debounce window proves every pre-wait mutation's flush
 *  has landed — a count-only/content-only check can otherwise pass on a flush
 *  that fired MID-ARRANGEMENT (e.g. between a split and a later sash drag),
 *  and a same-tab reload would then read the STALE hash (WRITE-PATH NOTE
 *  2026-08-31: the localStorage mirror is written synchronously at mutation
 *  time while the hash stays debounced, so the hash — the per-tab source of
 *  truth a reload reads FIRST — is the artifact that must be waited on). */
async function waitForQuiescentHash(
  page: Page,
  accept: (parsed: unknown) => boolean,
  what: string,
  timeoutMs: number,
): Promise<unknown> {
  const STABLE_MS = 700; // > 450ms debounce + poll margin
  const deadline = Date.now() + timeoutMs;
  let stableRaw: string | null = null;
  let stableSince = 0;
  while (Date.now() < deadline) {
    const blob = await readHashBlob(page);
    if (blob && accept(blob.parsed)) {
      if (stableRaw === blob.raw) {
        if (Date.now() - stableSince >= STABLE_MS) return blob.parsed;
      } else {
        stableRaw = blob.raw;
        stableSince = Date.now();
      }
    } else {
      stableRaw = null;
    }
    await page.waitForTimeout(80);
  }
  throw new Error(`${what} never appeared stably in the #state= hash within ${timeoutMs}ms`);
}

/** Wait until the saved layout carries the expected TOTAL panel count across
 *  all workspaces — in the URL HASH (#state=), QUIESCENTLY (see
 *  waitForQuiescentHash). The v3 schema wraps each workspace's serialized
 *  layout under `workspaces[*].layout`; this sums panels across every
 *  workspace so a multi-workspace save is validated. Returns a map of paneId →
 *  params aggregated across all workspaces. */
export async function waitForSavedLayout(
  page: Page,
  expectedTotalPanelCount: number,
  timeoutMs = 8000,
): Promise<Record<string, { params?: { url?: string; label?: string } }>> {
  const aggregate = (parsed: unknown): Record<string, unknown> | null => {
    if (typeof parsed !== "object" || parsed === null) return null;
    const wsList =
      (parsed as { workspaces?: Array<{ layout?: { panels?: Record<string, unknown> } }> })
        .workspaces ?? [];
    const panels: Record<string, unknown> = {};
    for (const ws of wsList) {
      const lp = ws.layout?.panels;
      if (lp && typeof lp === "object") {
        for (const [id, v] of Object.entries(lp)) panels[id] = v;
      }
    }
    return panels;
  };
  const parsed = await waitForQuiescentHash(
    page,
    (p) => {
      const panels = aggregate(p);
      return panels !== null && Object.keys(panels).length === expectedTotalPanelCount;
    },
    `saved layout with ${expectedTotalPanelCount} total panels`,
    timeoutMs,
  );
  return aggregate(parsed) as Record<
    string,
    { params?: { url?: string; label?: string } }
  >;
}

/** Wait until the persisted layout blob carries `name` for workspace `wsId` —
 *  in the URL HASH (#state=), QUIESCENTLY (see waitForQuiescentHash; the
 *  mirror leads the hash under the 2026-08-31 write path). Throws after
 *  timeoutMs. */
export async function waitForPersistedWorkspaceName(
  page: Page,
  wsId: string,
  name: string,
  timeoutMs = 8000,
): Promise<void> {
  await waitForQuiescentHash(
    page,
    (p) => {
      if (typeof p !== "object" || p === null) return false;
      const ws = (p as { workspaces?: Array<{ id: string; name: string }> }).workspaces?.find(
        (w) => w.id === wsId,
      );
      return ws?.name === name;
    },
    `workspace ${wsId} name "${name}"`,
    timeoutMs,
  );
}

/** The pane iframes' src attributes in DOM order, SKIPPING not-yet-assigned
 *  ones (""). Since S3b (lever B) a pane's src is assigned a moment AFTER its
 *  element is created (gated on the narrow SW's active worker — bounded ≤2s
 *  fail-open), so an immediate read during that window legitimately observes
 *  "" srcs. Filtering them makes every consumer's read mean "srcs actually
 *  assigned"; callers that must observe assignment use expect.poll on this.
 *  (The un-filtered read used to be a defense-in-depth check that a poisoned
 *  `javascript:` url never reached an unsandboxed iframe.src — that intent is
 *  preserved: an ASSIGNED src is still returned verbatim for such checks.) */
export async function iframeSrcs(page: Page): Promise<string[]> {
  return page.locator("iframe.pane-iframe").evaluateAll((els) =>
    (els as HTMLIFrameElement[]).map((e) => e.src).filter((s) => s !== ""),
  );
}

/** The Playwright `Frame` of ONE pane's iframe, resolved by DOM IDENTITY — the
 *  `iframe.pane-iframe` inside `[data-pane-id="<id>"]` — never by frame-list
 *  order or by "first child frame whose URL looks real". `page.frames()` order
 *  is NOT a pane mapping, so "the first real-URL child frame" can be ANY pane.
 *  VERIFIED AGAINST SOURCE (Playwright 1.65.0, playwright-core
 *  lib/coreBundle.js): `Frame.url()` returns `_url`, which a new-document
 *  navigation assigns only as it COMMITS (`Page.frameNavigated` →
 *  `frameCommittedNewDocumentNavigation`), so a sibling's `url()` turns real
 *  when ITS document commits; `frames()` is frame-tree (attach) order. So
 *  "the first real frame" is the earliest-attached sibling whose real-URL
 *  document has committed at scan time — commit ORDER between siblings does
 *  not decide it (two committing between polls → the earlier-attached one is
 *  returned even if it committed second). WHICH sibling that is is
 *  load-dependent — INFERRED from the history below, not source-verified.
 *  History — not a standing fact about this tree, and this is its ONE copy:
 *  in CI run 47524411495 the triple bare-Ctrl test in
 *  host-web/tests/real-embed-e2e/real-embed.spec.ts drove its gesture through
 *  that spec's `firstRealFrame` helper while expecting `panes()[0]`. OBSERVED
 *  in the retained trace: the host — correctly — attributed the overlay to
 *  pane-2 (expected "pane-1", received "pane-2"); the trace records no
 *  navigation events, and its first frame capture after the pick holds a
 *  snapshot of pane-2's iframe and of no other child frame. INFERRED
 *  (consistent with that capture; a forced-order probe was REPORTED to
 *  reproduce it): pane-2's document had committed while pane-1's had not yet
 *  AT THE PICK. Per-frame commit timing was NOT observed; it remains inferred.
 *  That spec's "forced-order regression: pane identity wins over frame-list
 *  commit order" test pins this helper against `firstRealFrame` side by side
 *  under a HELD document — deterministic, unlike that CI run's timing.
 *  Resolving from the pane's own iframe element makes the driven frame and
 *  the pane id ONE identity. Safe to call BEFORE the iframe's document
 *  commits: Playwright keys a Frame by its DevTools frame id, which survives
 *  that navigation. Callers still owe the frame their own readiness waits
 *  (this returns as soon as the frame is addressable). */
export async function paneFrame(page: Page, id: string): Promise<Frame> {
  const handle = await page.locator(`[data-pane-id="${id}"] iframe.pane-iframe`).elementHandle();
  // A fresh iframe's content frame can attach an instant AFTER its element
  // (Playwright's frame tree is fed by async CDP events) — poll, don't read once.
  let frame: Frame | null = null;
  await expect
    .poll(async () => (frame = await handle.contentFrame()), {
      timeout: 30_000,
      message: `pane ${id}: iframe content frame attached`,
    })
    .not.toBeNull();
  return frame!;
}

// Host-theme contract — single-sourced from host-web/src/theme.ts (LS_KEY, the
// {v:1,data} envelope written by setHostTheme/persistSignal, and HOST_THEMES —
// the offerable set the picker renders, so no spec hand-counts the catalog).
export { HOST_THEMES, LS_KEY } from "../../src/theme";
export const hostThemeEnvelope = (id: string) => JSON.stringify({ v: 1, data: id });
