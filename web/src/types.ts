// Mirrors the subset of OpenCode's Session we need for the tree. Payloads are
// passed through by the daemon untouched, so extra fields are present but
// ignored here.
export interface Session {
  id: string;
  parentID?: string;
  projectID?: string;
  title?: string;
  directory?: string;
  // OpenCode persists the session's current model server-side; we read it
  // instead of keeping a client-side per-session model map. NOTE: session.model
  // names the model `id` (not `modelID`, which is what message.model uses).
  model?: { providerID: string; id?: string; modelID?: string; variant?: string };
  time?: { created?: number; updated?: number };
}

// Per-session gate facts the daemon stamps into the snapshot so the client can
// tell "this session's data is fully aggregated" from "still loading after a
// restart" WITHOUT opening it. `hydrated` mirrors Go's GateFacts.Hydrated
// (pkg/state/store.go): true once SOME message state exists for the session (a
// live tail OR a history hydrate) — NOT necessarily "fully loaded" (that is
// `messagesLoaded`, a separate stricter field). The daemon serves HTTP while
// still aggregating after a restart, so early snapshots have hydrated=false for
// sessions whose tail hasn't been pulled yet — the client uses that to show a
// loading hint instead of looking stale/empty.
//
// WIRE-FIELD ALIAS (audit L-03 / L-09, Posture B): the daemon DUAL-EMITS the
// exact-name aliases `hasMessages` (of `hydrated`) and `permissionWasBlocked`
// (of `permission_blocked`) with the SAME values, during a transition window.
// The SPA reads the NEW `hasMessages` (it does not currently read either
// permission field — both stay declared for non-SPA consumers / future reads);
// the old names stay declared here because they remain on the wire for a stale
// un-reloaded tab. Removal of the old names is gated on an operator-approved
// cutoff; see docs/ai/wire-field-deprecation.md.
export interface GateFacts {
  hydrated?: boolean;
  // hasMessages is the exact-name alias of `hydrated` — "some message state
  // exists". This is the field the SPA READS (hydrated is retained on the wire
  // only for a stale tab). Same value as hydrated during the alias window.
  hasMessages?: boolean;
  // messagesLoaded mirrors Go's GateFacts.MessagesLoaded (pkg/state/store.go):
  // the STRICT "daemon has fetched this session's FULL message history" memo,
  // distinct from `hydrated`/`hasMessages` (which is true once ANY message
  // state exists — including a partial live-event-only entry). On the
  // async-hydration path the Stream-2 first-open snapshot sends immediately
  // WITHOUT waiting for the upstream fetch, so the snapshot's gate carries
  // messagesLoaded=false until the background load completes; the client keeps
  // its loading UI up until the messages.loaded event (or a gate with
  // messagesLoaded=true) lands.
  // NAMING NOTE (audit L-02 / remediation M11): this server GateFacts field is
  // the daemon-side fetch memo. The FE previously mirrored it under the SAME
  // spelling (a client SyncState.messagesLoaded map), which collided with this
  // wire field despite describing a materially different per-client fact; the
  // client map is now SyncState.messagesDelivered (web/src/sync/store.ts) so the
  // two no longer imply semantic equivalence. The wire spelling here is
  // unchanged.
  messagesLoaded?: boolean;
  // permissionWasBlocked is the exact-name alias of `permission_blocked` — the
  // sticky historical "permission blocking occurred" fact. Retained alongside
  // the old name on the wire during the alias window. (The SPA does not
  // currently read either name; declared so future reads adopt the exact one.)
  permissionWasBlocked?: boolean;
  activity?: string;
  // Fleet-watch projection (gauge-semantics slice; ADDITIVE schema-1 gate
  // fields, snake_case on the wire exactly as the Go tags spell them):
  // fleet_selected is the tri-state "effective root + unarchived" flag the
  // fleet rollup folds on (nil = the producing daemon predates the
  // projection); the subtree_pending_* counts are the per-kind/union
  // pending SESSION counts over the session's subtree (inclusive of self) —
  // a subagent child's wait surfaces on its root; subtree_error /
  // subtree_retry are the per-kind subtree ACTIVITY session counts
  // (inclusive of self — the fleet session_error/session_retry fold
  // inputs); unread is the ROOT-scoped finished-unread badge (the same
  // signal the SPA's own unread dot renders and POST /vh/ack clears — see
  // Snapshot.unread below; on the gate it is a presence-aware pointer-ish
  // optional: absent = the producing daemon predates the field, false =
  // supported zero). The SPA does not read these gate fields yet (ordinary
  // snapshots stay complete; the watch UI is future work); declared so the
  // wire contract is documented where the rest of GateFacts lives.
  fleet_selected?: boolean;
  subtree_pending_permission?: number;
  subtree_pending_question?: number;
  subtree_pending_input?: number;
  subtree_error?: number;
  subtree_retry?: number;
  unread?: boolean;
  [k: string]: unknown;
}

// ProjectConstants (Phase 3 snapshot trim): when the client opts in via
// `?hoist=1`, the server strips the per-session model/projectID/directory
// fields (which are constant across all sessions in one project) and hoists
// them into this snapshot-level map. The client resolves a session's model
// via selectors.sessionModel, which falls back to projectConstants.model when
// the per-session field is absent. ADDITIVE/back-compat: old clients never
// send hoist=1, so they always get the per-session fields and never see this
// map; new clients send hoist=1 and read the map. All fields optional because
// the server only populates what it could hoist (and older daemons omit the
// map entirely). `model` mirrors Session.model's shape (a JSON object).
export interface ProjectConstants {
  model?: { providerID: string; id?: string; modelID?: string; variant?: string };
  projectID?: string;
  directory?: string;
}

export interface Snapshot {
  seq: number;
  // Daemon generation (pkg/state/store.go Snapshot.Epoch). Stable for the life
  // of a process; CHANGES across a restart. The client reads it (and/or the
  // X-VH-Epoch response header) to detect a server restart mid-connection and
  // merge-protect its caches against mid-aggregation snapshots. Optional for
  // back-compat with older daemons that didn't emit it.
  epoch?: string;
  // Per-session gate facts (hydrated state). Optional; older daemons omit it.
  gate?: Record<string, GateFacts>;
  sessions: Session[];
  messages?: Record<string, unknown[]>;
  // Per-session bounded-window metadata (Phase 1 server-side projection). When
  // present, each entry describes the tail that was shipped in `messages[id]`:
  // whether older messages exist beyond the window (`has_older`), the oldest
  // resident id (`oldest_loaded_id`), and the dual-bound that stopped the
  // projection (`count_limited`/`bytes_limited`). Older servers (pre-Phase-1)
  // omit this map AND ship the whole transcript, so absence is treated as
  // has_older=false (nothing to fetch). See MessageWindowMeta.
  messageWindows?: Record<string, MessageWindowMeta>;
  statuses?: Record<string, unknown>;
  activity?: Record<string, string>;
  permissions?: Record<string, Permission[]>;
  questions?: Record<string, Question[]>;
  // unread is the SPA's OWN finished-unread surface: the list of ROOT
  // session ids currently marked finished-unread (root-scoped; cleared by
  // the SPA's POST /vh/ack). DISTINCT from the per-entry gate fact
  // `GateFacts.unread` (the fleet-watch projection of the SAME store mark —
  // same signal, different carrier: this array is the SPA's snapshot
  // transport, the gate field is the controller fold's lean transport).
  unread?: string[];
  // Per-session todos. The daemon stores the raw `todo.updated` properties, so
  // each value is the ENVELOPE `{ sessionID, todos: [...] }`, not the bare array.
  // The FE no longer consumes this stream-side todos map (P5 moved the open
  // session's todos to GET /vh/session/:id/subtree-todos polling); the field is
  // retained on the wire shape because the server still emits it.
  todos?: Record<string, unknown>;
  // Per-session agent name (of the most recent assistant turn), seeded by the
  // daemon from a lightweight message tail so the tree can render per-agent
  // chips on a COLD snapshot before any session is opened (the tree snapshot
  // carries no messages). A snapshot-only facet — NOT on the Session payload —
  // so it survives per-session upsert events. See sessionLastAgent.
  lastAgents?: Record<string, string>;
  // Per-session current-verb facet (raw tool primitive) so an UNOPENED
  // task-tool subagent's chat row can show rich activity ("Reading parser.go")
  // WITHOUT loading Tier-B (message) data. The daemon seeds this in the tree
  // snapshot (alongside lastAgents) and pushes live on tool transitions via the
  // activity.verb event; the client formats it through the EXISTING
  // toolVerb/toolSubject (Path B2 — Go does not replicate the per-tool target
  // picker). Empty tool = no active facet for that session.
  currentVerbs?: Record<string, VerbFacet>;
  // ProjectConstants (Phase 3 snapshot trim): present when the client opts
  // into `?hoist=1`. The server hoists the per-session model/projectID/
  // directory (constant across all sessions in a project) into this map and
  // strips them from each session's info. The client resolves via
  // selectors.sessionModel (fallback to projectConstants.model). Absent on
  // non-hoisted snapshots (old clients, legacy Snapshot path). See
  // ProjectConstants.
  projectConstants?: ProjectConstants;
  // Slice-A (D4): when present, this is a FRONTIER-SCOPED partial detail frame
  // (tree-Stream-1 cold/reconnect only), NOT a full snapshot. The scoped
  // installer (tree-transport.ts) reads `partial` to apply each map by its
  // authority tag instead of the full wholesale-replace path (applySnapshot →
  // projectSnapshot). Absent on every full snapshot (/vh/snapshot, firehose,
  // session-selected, coordapi, MCP) — absence ⇒ full = wholesale-replace.
  partial?: PartialMeta;
}

// Slice-A: per-map authority for a frontier-scoped partial detail frame. The
// tree-Stream-1 detail frame carries FRONTIER-scoped
// sessions/activity/gate/lastAgents/currentVerbs (merge — preserve buried
// detail outside `scope`) and GLOBAL questions/permissions/unread
// (authoritative-replace — Q/P/unread are always frontier subsets in practice
// since pending-input sessions are promoted to the active frontier, but the
// global tag makes the clear-replied-questions semantics explicit).
// todos/statuses/messages are OMITTED. The scoped installer keys off each tag:
// "global" = authoritative-replace, "frontier" = merge (scope ids only),
// "omitted" = ignore.
export type PartialMapAuthority = "global" | "frontier" | "omitted";
export interface PartialMeta {
  mode: string; // "tree-stream-1-frontier"
  scope: string[]; // exact frontier session IDs (the merge set)
  authority: Record<string, PartialMapAuthority>; // map-name → authority
  ringGap?: boolean; // true ONLY on a same-epoch ring-gap reconnect → invalidate buried not-in-scope (D1)
}

// Tier-A "current verb" facet: the RAW tool part primitive the daemon emits so
// the client can render rich activity for an UNOPENED subagent. `state` carries
// only the salient fields (status/input/time.start) — Go trims output/error/
// metadata so the byte payload is stable across running-tool output growth
// (idempotent emission, no churn). The client never interprets this struct in
// Go; it feeds {tool, state} back into toolVerb/toolSubject verbatim.
export interface VerbFacet {
  tool: string;
  state?: {
    status?: string;
    input?: Record<string, unknown>;
    time?: { start?: number };
  };
}

// One agent todo (OpenCode's TodoWrite). The daemon passes the payload through
// untouched; we only read content/status. status is OpenCode's set:
// pending | in_progress | completed (| cancelled).
export interface TodoItem {
  id?: string;
  content?: string;
  status?: string;
  priority?: string;
  [k: string]: unknown;
}

// A pending question (OpenCode's interactive "ask the user" request). One
// request can carry several questions, each with selectable options and an
// optional free-text custom answer.
export interface QuestionOption {
  label: string;
  description?: string;
}
export interface QuestionItem {
  question: string;
  header?: string;
  options?: QuestionOption[];
  multiple?: boolean;
  custom?: boolean;
}
export interface Question {
  id: string;
  sessionID: string;
  questions: QuestionItem[];
  tool?: string;
  [k: string]: unknown;
}

// SELF activity of a tree node. "" is the WIRE's never-seeded value: Go's
// Node.Activity has NO omitempty (pkg/state/tree_node.go), so a mid-hydrate
// frontier/rebuilt node serializes the zero value. Established observations
// carry one of the four real states; use activityEstablished (treeSelectors)
// to distinguish before making a demote decision off working(), which CONFLATES
// "" with "idle".
export type Activity = "idle" | "busy" | "retry" | "error" | "";

export interface Permission {
  id: string;
  sessionID: string;
  type?: string;
  title?: string;
  // OpenCode's permission Request: the category (e.g. "bash"/"edit"), the
  // command/path patterns it covers, and tool metadata (often {command,...}).
  permission?: string;
  patterns?: string[];
  // The arity-prefix wildcard patterns OpenCode grants server-side when the
  // operator replies "always" (e.g. ["git diff *", "npm run build *"]). The
  // daemon relays the permission payload untouched (pkg/state/store.go), so
  // this field is already present at runtime — declaring it here lets
  // PermissionCard surface the "Always" grant set instead of approving it
  // blind. ["*"] is the single-catch-all special case.
  always?: string[];
  metadata?: Record<string, unknown>;
  [k: string]: unknown;
}

export type ConnStatus = "connecting" | "live" | "reconnecting";

// Messages/parts are passed through raw; we only rely on a few envelope fields.
export interface MessageInfo {
  id: string;
  sessionID: string;
  role: "user" | "assistant";
  time?: { created?: number; completed?: number };
  [k: string]: unknown;
}

export interface Part {
  id: string;
  sessionID: string;
  messageID: string;
  type: string;
  // Wire flag (opencode session schema, `synthetic?: boolean`): OpenCode
  // injected this part (a prompt-input expansion, a reminder, the compaction
  // nudge) — the operator did not type it. At opencode v1.18.14 every writer
  // attaches it to parts of USER messages: 26 sites to text parts, and one to
  // the Read tool's attachment FILE parts (`session/prompt.ts`, the
  // `result.attachments` spread of the file-part expansion, :877-886). The
  // schema declares the field on `TextPart` only, but that flagged file part
  // still arrives on the wire with the key — hence the flag on this generic
  // `Part`. No assistant-side writer sets it at that version.
  synthetic?: boolean;
  time?: { start?: number; end?: number };
  [k: string]: unknown;
}

export interface MessageView {
  id: string;
  info: MessageInfo;
  partOrder: string[];
  parts: Record<string, Part>;
}

export interface SessionMessages {
  order: string[];
  byId: Record<string, MessageView>;
}

// Server-side bounded-window metadata — mirrors Go's `state.WindowMeta` wire
// shape (pkg/state/store.go Phase 1). Carried alongside the bounded message
// tail in two places: (1) `Snapshot.messageWindows[id]` for the cold-load
// wholesale-replace path, and (2) the outer `messages.batch` payload's `window`
// field for the SSE cold-batch path. Every field is optional because older
// servers (pre-Phase-1) emit neither the map nor the field — the client treats
// absence as "unbounded server, nothing older to fetch" (has_older=false).
export interface MessageWindowMeta {
  // Oldest message id resident in the shipped window (top of the tail). Empty
  // when no messages shipped.
  oldest_loaded_id?: string;
  // Server reports there are STRICTLY OLDER messages beyond the window. Drives
  // the client's "Load older" affordance. False for an unbounded server.
  has_older?: boolean;
  // Diagnostic counts — present when a bound was hit, useful for telemetry /
  // operator-facing diagnostics.
  message_count?: number;
  serialized_bytes?: number;
  count_limited?: boolean;
  bytes_limited?: boolean;
  // Oversized-anchor diagnostics — set ONLY when a single message exceeded the
  // byte budget and was returned alone (the atomic-message guarantee).
  oversized_item?: boolean;
  actual_bytes?: number;
  budget_bytes?: number;
}

