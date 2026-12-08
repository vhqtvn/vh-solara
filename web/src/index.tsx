// GENERATED highlight stylesheet — the exact bytes of the daemon's
// /vh/highlight.css (render.New().HighlightCSS()). Must stay the FIRST CSS
// import so its rules land unlayered and ahead of all app rules in the hashed
// app stylesheet; pane docs no longer fetch /vh/highlight.css per pane (the
// 2026-10-10 P0 serialized-same-URL-fetch fix). Byte parity with the handler
// is enforced by pkg/web/highlight_parity_test.go; regenerate with
// VH_REGEN_HIGHLIGHT_CSS=1 go test ./pkg/web/ -run TestHighlightParityGeneratedCSSArtifact
import "./styles/highlight.generated.css";
import { render } from "solid-js/web";
import { createEffect, createRoot, on } from "solid-js";
import App from "./App";
import StandaloneCode from "./components/StandaloneCode";
import { projectDir, startSync, state } from "./sync";
import { agents, loadAgents } from "./agents";
import { loadModels, models } from "./models";
import { startLifecyclePolling } from "./opencode-lifecycle";
import { applyTheme, onThemeApplied } from "./theme";
import { broadcastTheme } from "./themeTokens";
import { syncThemeColorMeta } from "./themeColorMeta";
import { postCodeTheme } from "./code/frame";
import { applyFont, applyMonoFont } from "./font";
import "./prefs"; // import for side effect: DOM-affecting prefs apply reactively on load
import { registerServiceWorker, startVersionCheck } from "./pwa";
import { initProtocolHandler } from "./protocol";
import { initPwaInstall } from "./pwa-install";
import { installCsrf } from "./csrf";
import { installViewport, resyncViewport } from "./viewport";
import { installScrollEdges } from "./lib/scrollEdges";
import { startPresence } from "./alerts";
import { startHeartbeat } from "./heartbeat";
import { startStatusEmitter } from "./statusEmitter";
import { startSelectListener } from "./selectListener";
import { startTailListener } from "./tailListener";
import { startPaneVisibility, installPaneAnimationGate, onPaneVisibilityChange } from "./paneVisibility";
import { startHostGesture } from "./hostGesture";
import { refreshProjectSettings } from "./projectSettings";
import "./styles/main.css";

// Best-effort: re-fire loadAgents()/loadModels() and retry while agents stay
// empty, so a flaky first /oc/agent response (OpenCode not yet connected when
// the stream opened) recovers WITHOUT a page reload. Idempotent — loadAgents
// overwrites agents() and re-resolves the default on every call, and the
// `ensuring` guard keeps concurrent triggers single-flight. Stops as soon as
// agents() populates. This is what un-sticks the "new-session draft shows no
// agent" screen: the boot load bailed silently (agents() left []), and since
// projectDir doesn't change afterward nothing re-triggered it. A rejecting
// fetch is caught and retried the same way — it never mutates agents(), so the
// empty state stays intact and the budget keeps counting down.
let ensuring = false;
async function ensureAgentsLoaded() {
  if (ensuring) return;
  ensuring = true;
  try {
    for (let attempt = 0; attempt < 6 && agents().length === 0; attempt++) {
      try {
        await loadAgents();
      } catch {
        // reject = treat as still empty; continue retry budget
      }
      if (agents().length > 0) break;
      if (attempt < 5) await new Promise((r) => setTimeout(r, Math.min(500 * 2 ** attempt, 8000)));
    }
    // Models are best-effort here: sendText fetches them on demand too, but a
    // reload on stream-ready lets the model button appear alongside the agent
    // dropdown and clears the readyToSend gate.
    if (models().length === 0) void loadModels();
    // NOTE: we intentionally do NOT surface a generic "OpenCode may not be
    // connected" notification here. OpenCode connectivity/health is owned by
    // the lifecycle store (opencode-lifecycle.ts) and surfaced by the
    // OpenCodeHealthPanel — agent loading is a separate concern and can also
    // fail for non-OC reasons. The retry loop above recovers silently on the
    // next reconnect; a persistent agent-list failure is rare and not worth a
    // misleading OC-down banner.
  } finally {
    ensuring = false;
  }
}

installCsrf(); // must run before any fetch
installViewport();
applyTheme();
applyFont();
applyMonoFont();

const root = document.getElementById("root")!;
const standalone = new URLSearchParams(location.search).get("standalone");

if (standalone === "code") {
  // Code viewer hosted in an iframe by the main app: render ONLY the viewer and
  // skip the full app's session/stream/PWA machinery. The project dir comes from
  // the URL; theme/localStorage is shared same-origin with the parent.
  render(() => <StandaloneCode />, root);
  installScrollEdges();
} else {
  // Route EVERY theme apply — local setThemeId/setCustomTheme AND the
  // cross-document `storage` sync + visibility catch-up in theme.ts — to the
  // surfaces that style themselves: embedded registered views (semantic
  // --vh-* tokens via postMessage) and the framed code viewer (vh-code:theme
  // nudge; it re-applies the shared same-origin localStorage theme). Registered
  // HERE (not imported by theme.ts) so theme stays a leaf module, and only in
  // the main app — the standalone code-viewer document never pushes.
  onThemeApplied(() => {
    broadcastTheme();
    postCodeTheme();
  });
  // theme-color meta ↔ the active theme. Android Chrome paints a standalone
  // PWA's status bar from the MAIN-FRAME document's meta — in the single-server
  // posture that is this document (the folded posture's main frame is the host
  // shell, which calls the SAME shared syncThemeColorMeta on its own document
  // — host-web/src/theme.ts). index.html's static value is only the pre-boot
  // fallback. Same registry as the pushes above, so EVERY apply route keeps
  // the meta in step; plus ONE direct call, because the boot applyTheme()
  // above ran before this listener existed. See themeColorMeta.ts.
  syncThemeColorMeta();
  onThemeApplied(syncThemeColorMeta);
  // Embed-gated document-liveness heartbeat (no-op when standalone). When this
  // SPA is embedded by the vh-solara host shell, it heartbeats so the host can
  // drive a per-pane "document alive / reloaded / no recent signal" indicator.
  // Installed early so the handshake listener is registered before the host's
  // iframe load event delivers it. See host-web/docs/heartbeat-protocol.md.
  startHeartbeat();
  // P1 session-attention emitter (no-op when standalone). Same embed gate +
  // captured-origin security pattern as the heartbeat; posts a {type:"status"}
  // message idempotent-on-change so the host can decorate each pane with the
  // current (dir,session)'s attention/activity (distinct from Q1-C liveness).
  // See web/src/statusEmitter.ts.
  startStatusEmitter();
  // P4 enabler: host→pane reverse-nav select listener (no-op when standalone).
  // Same embed gate + inbound source-guard + payload-allowlist security pattern
  // as the heartbeat/status bridges. When the host posts a
  // {type:'vh-host-select',dir,session}, the SPA performs a survival-safe
  // SPA-INTERNAL route change (setSelectedId/switchProject) — the iframe element
  // + src are NEVER touched. See web/src/selectListener.ts.
  startSelectListener();
  // Host tail/follow command listener (no-op when standalone). Same embed gate
  // + inbound source-guard + payload-allowlist security pattern as the select
  // listener. When the host posts a {type:"vh-host-tail",following:true}, the
  // SPA force-follows the chat tail via its own jumpToLatest() ("↓ Latest")
  // path — a survival-safe SPA-INTERNAL scroll action; the iframe element
  // + src are NEVER touched. The round-trip signal is the statusEmitter's
  // {type:"status"} emission (its key now includes `following`). See
  // web/src/tailListener.ts.
  startTailListener();
  // Pane visibility (document hidden OR host-hidden dockview pane): polling
  // loops (lib/poll.ts) pause while the operator can't see this pane. The
  // host posts {type:"vh-host-visibility",visible}; standalone it tracks only
  // document.visibilityState. See web/src/paneVisibility.ts.
  startPaneVisibility();
  // Re-sample --app-h when the pane is revealed (host tab switch / un-hide):
  // a size change while host-hidden may not have been observed. See viewport.ts.
  onPaneVisibilityChange((visible) => {
    if (visible) resyncViewport();
  });
  // Animation gate driven by the same signal: toggles .pane-hidden on <html>
  // so ALL CSS animations pause while the operator can't see this pane (a
  // hidden iframe's animations otherwise keep the refresh driver ticking).
  // See paneVisibility.ts → installPaneAnimationGate + tokens.css.
  installPaneAnimationGate();
  // Host gesture recognizer (no-op when standalone). Same embed gate +
  // captured-origin security pattern as the heartbeat/status/select bridges.
  // When embedded, recognizes a triple completed bare-Ctrl (desktop) / 3-finger-tap (mobile)
  // gesture and forwards ONE closed postMessage intent
  // ({type:"host-gesture", gesture:"layout-overlay-request"}) so the host can
  // open its layout overlay anchored to the source pane. The host derives the
  // source pane from event.source — the SPA sends no IDs. See
  // web/src/hostGesture.ts.
  startHostGesture();
  startSync();
  // OpenCode lifecycle health polling (independent of the worker SSE stream):
  // the worker being reachable (state.status "live") only means the vh-solara
  // worker is up — OpenCode itself may still be starting/failed. This adaptive
  // poll feeds the OpenCodeHealthPanel which replaces the old generic
  // "OpenCode may not be connected" inference.
  startLifecyclePolling();
  void loadModels();
  void loadAgents();
  // Agents and models are project-scoped (OpenCode resolves them per directory).
  // Reload them when the active project changes so a switch doesn't keep the old
  // project's agent list / models. defer: the initial load is the two calls above.
  createRoot(() =>
    createEffect(on(projectDir, () => { void loadAgents(); void loadModels(); }, { defer: true })),
  );
  // Re-fire agent/model loads when the OpenCode connection becomes live — /oc/*
  // is routable once the tree stream is up. The boot calls above may run before
  // OpenCode is connected and silently bail (agents()/models() left empty);
  // reacting to state.status → "live" is the reliable re-trigger, since both
  // the stream's first open (onopen) and every reconnect set status to "live".
  // defer: the boot calls own the very first attempt; this fires on each
  // connecting→live transition (initial open AND reconnect after a drop).
  // S3 supplement: ALSO re-pull project settings here. refreshProjectSettings
  // otherwise only runs on projectDir change (App.tsx), so a reconnect after a
  // server restart — where the project.jsonc watch EventSource also died and
  // re-opened — could leave agent-style chips stale until a manual reload.
  createRoot(() =>
    createEffect(
      on(
        () => state.status === "live",
        (live, prev) => {
          if (live && !prev) {
            void ensureAgentsLoaded();
            void refreshProjectSettings();
          }
        },
        { defer: true },
      ),
    ),
  );
  registerServiceWorker();
  startVersionCheck();
  initPwaInstall();
  // Stage (do NOT act on) an inbound web+vhsolara: payload from the launched
  // URL. The confirm prompt (components/ProtocolConfirm.tsx) is the only act
  // path. See web/src/protocol.ts.
  initProtocolHandler();
  startPresence();
  render(() => <App />, root);
  installScrollEdges();
}
