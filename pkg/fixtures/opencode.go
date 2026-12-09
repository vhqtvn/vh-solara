// Package fixtures provides a production-shaped fake OpenCode server for the
// frontend harness: deterministic sessions/messages/diffs plus a /event stream
// that simulates a live streaming assistant response when a prompt is posted.
// It lets the real aggregator + web server + render pipeline run end-to-end
// without a real `opencode` binary (mirrors trueai-dev's gated fixture mode).
package fixtures

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// demoDir is the single consolidated project directory under which ALL real
// fixture sessions live. The e2e suite loads this dir explicitly (via ?dir=)
// so no test relies on the synthetic default-project/cwd path. The /session
// handler returns the full real session set for this dir; any other non-empty
// dir still gets the synthetic per-directory placeholder so the project
// switcher remains demoable for dirs with no real sessions.
//
// It is a VAR (not const) so the fixtureserver can repoint it to a real
// writable on-disk directory (SetDemoDir) — required by tests that write into
// the project tree (e.g. attachment upload, which creates
// <demoDir>/.vh-solara/sessions/<sid>/attachments). The default "/work/demo"
// stays for Go unit tests that never touch the filesystem.
var demoDir = "/work/demo"

// SetDemoDir repoints the consolidated demo project directory (and the
// directory all seeded sessions report). Must be called before New(). Used by
// the fixtureserver to point demoDir at a real writable path it created on
// disk; Go unit tests leave the default (no FS writes needed).
func SetDemoDir(d string) {
	if d != "" {
		demoDir = d
	}
}

// DemoDir returns the current consolidated demo directory (the fixtureserver
// exposes it to e2e via env so the TS test harness and the Go fixture agree).
func DemoDir() string {
	return demoDir
}

// FakeOpenCode implements the subset of OpenCode's HTTP API the daemon uses.
type FakeOpenCode struct {
	mu          sync.Mutex
	sessions    []map[string]any
	messages    map[string][]messageWithParts // sessionID -> ordered messages
	subs        map[int]chan string
	nextSub     int
	counter     int
	pendingQ    map[string]string             // questionID -> sessionID
	pendingQReq map[string]map[string]any     // questionID -> full question request
	pendingP    map[string]map[string]any     // permissionID -> full permission request
	archived    map[string]bool               // sessionID -> archived (native time.archived)
	busy        map[string]string             // sessionID -> status type (busy/retry); mirrors /session/status
	baseline    map[string][]messageWithParts // sessionID -> seeded message list snapshot for /fixture/reset
	// resetGen is a per-session generation counter bumped by handleFixtureReset.
	// simulatePrompt captures the generation active at turn-start and gates its
	// DEFERRED session.idle emit on it being unchanged. A [[stall]] goroutine
	// leaked across serial e2e tests (tests 4/9 sleep 5s server-side and do not
	// wait) would otherwise emit a stale session.idle AFTER a later test's
	// beforeEach reset + that test's own send — racing the new turn's
	// session.status busy and clearing working() mid-turn (the :693 flake:
	// .working-text never appears because the leaked idle cancels the busy).
	// Bumping the generation on reset makes the leaked defer a no-op; the reset
	// emits its own session.idle, so no event is lost. Sibling of the 2f6e697
	// message-accumulation fix — same "aggregator-store-clear must reach the
	// event feed" rationale, on the busy/idle axis instead of the message axis.
	resetGen        map[string]uint64 // sessionID -> generation, bumped on /fixture/reset
	promptAsyncMode PromptAsyncMode   // test-only; default PromptAsyncNormal (see PromptAsyncMode doc)
	createMode      CreateMode        // test-only; default CreateNormal (see CreateMode doc)

	// --- send-net-resilience slice-2a additions (strictly additive) ---
	//
	// promptPersistDelay is the DelayedPersist commit delay (TEST-ONLY; zero =
	// no delay). Guarded by f.mu; see SetPromptAsyncPersistDelay.
	promptPersistDelay time.Duration
	// restartGen is the whole-fake restart generation, bumped by
	// SimulateRestart (TEST-ONLY). A DelayedPersist arrival captures the
	// generation active when it arrived; the deferred commit executes ONLY IF
	// the generation is unchanged — a simulated restart between arrival and
	// commit discards the pending commit exactly like a real process restart
	// discards an un-flushed write-ahead log entry (committed messages
	// survive). Guarded by f.mu.
	restartGen uint64

	// --- test-only exact-GET seam for the reconcile in-flight-guard e2e test ---
	//
	// Off by default: reconcileGetBlock == nil means the exact message-GET
	// (GET /session/:sid/message/:mid) behaves exactly as before. ArmReconcileGetBlock
	// installs a sentinel channel; while armed, every exact message-GET BLOCKS on
	// <-reconcileGetBlock until ReleaseReconcileGetBlock closes it — letting a test
	// hold a reconcile pass's lookup mid-flight so concurrent passes can be shown to
	// be single-flighted by the Server's queueReconcileInFlight guard. The GET blocks
	// OUTSIDE reconcileGetHookMu so the fake never deadlocks (Arm/Release only ever
	// read/swap the channel ref under the lock).
	//
	// reconcileGetCount is an always-on atomic counter of exact message-GETs. It is
	// harmless to existing fixtures/tests (none read it) and gives the in-flight-guard
	// test a race-free observable for "how many reconcile passes reached the lookup".
	reconcileGetHookMu sync.Mutex
	reconcileGetBlock  chan struct{}
	reconcileGetCount  int64 // atomic; counts every exact message-GET

	// promptArrivals counts POST /session/:id/prompt_async arrivals — the route
	// /vh/send forwards through agg.Client().Prompt (pkg/opencode/client.go).
	// TEST-ONLY observability for the P7 Slice 3 e2e (tests/e2e): a CAS-bearing
	// /vh/send that is AWAITING the abort-settle gate has NOT yet reached
	// prompt_async (it is blocked in Store.WaitAbortSettling before calling
	// Prompt), so its arrival stays uncounted until the gate opens and the fresh
	// CAS forwards — giving the test a race-free "zero prompts during the await,
	// exactly one on release" observable. Guarded by f.mu; never read by the
	// shipped binary or by existing fixtures/tests.
	promptArrivals map[string]int

	// promptArrivalIDs records the messageID body field of every prompt_async
	// arrival, per session (TEST-ONLY, slice 2b phase 2). It makes the
	// same-msgid contract of certified redelivery WIRE-observable: a
	// post-restart-barrier redispatch must carry the ORIGINAL correlation
	// id on its second POST, and this slice is the only witness (the queue
	// item alone cannot prove which id each wire attempt carried). Guarded
	// by f.mu, appended in the same critical section as promptArrivals so
	// the two counters can never disagree. Never read by the shipped binary.
	promptArrivalIDs map[string][]string

	// messagesBeforeCount is an always-on atomic counter of backward-cursor
	// message-list GETs (GET /session/:sid/message?before=...). Harmless to
	// existing fixtures/tests (none read it); gives the OF1 oversized-floor
	// boundary-demand e2e a race-free observable for "did the D-trigger's
	// EnsureOlderMessages actually reach opencode" and for the anti-misfire
	// assert (zero backward fetches before the walk reaches the resident
	// floor).
	messagesBeforeCount int64 // atomic

	// --- test-only agent-evidence hold latch (composer-hydration e2e) ---
	//
	// The agenthold session's message-LIST GET (GET /session/agenthold/message)
	// blocks on <-agentHoldBlock while armed. See handleFixtureAgentHoldArm —
	// the /fixture/agent-hold/{arm,release,reset} control surface. The GET
	// blocks OUTSIDE f.mu (same discipline as the slow-sleep and the
	// reconcileGetBlock seam above) so the held fetch can never stall the
	// /session list, the SSE emit fan-out, or sibling sessions' cold-seed.
	agentHoldMu    sync.Mutex
	agentHoldBlock chan struct{}

	// --- test-only reply-hold latch (send-net-resilience slice 4a e2e) ---
	//
	// One-shot park for the NEXT permission/question reply POST: while armed
	// for a kind, that kind's canonical reply route neither applies nor
	// answers — it parks until /fixture/reply-hold/release chooses a posture,
	// or the request context dies (the daemon cancels the upstream call when
	// the SPA's 10s reply bound aborts — the parked reply then stays
	// UNapplied, exactly the unconfirmed-outcome world the slice-4a card
	// states model). Release postures:
	//   pass  — discard the parked reply; pending stays intact (the retry
	//           hits a still-pending request and succeeds — retry-then-
	//           success e2e);
	//   apply — process the parked reply post-hoc (clear + emit replied; the
	//           daemon→FE clear event converges the card with no retry at
	//           all — the event-convergence e2e);
	//   drop  — clear pending WITHOUT emitting (the shutdown-finalizer
	//           world: no event ever comes; the retry 404s → the daemon maps
	//           it to 410 → the gone-terminal e2e).
	// All guarded by replyHoldMu; the parked handler blocks OUTSIDE f.mu and
	// is bounded by its request context (same discipline as agentHoldBlock),
	// so a parked reply can never stall the SSE fan-out or sibling requests.
	// Off by default; existing fixtures/tests never arm it.
	replyHoldMu     sync.Mutex
	replyHoldArmed  bool
	replyHoldKind   string        // "permission" | "question" (valid when armed)
	replyHoldParked bool          // a reply POST is parked right now
	replyHoldID     string        // the parked reply's request id
	replyHoldApply  func()        // applies the parked reply (captured payload)
	replyHoldMode   string        // "" until release: pass | apply | drop
	replyHoldWake   chan struct{} // closed by release to wake the parked POST

	// --- test-only new-session cold-hold latch (lane-6 new-session reveal e2e) ---
	//
	// While armed, the message-LIST GET (GET /session/:sid/message… — the
	// fall-through below, same interception point as agentHoldBlock and the
	// slow-sleep) blocks for any session whose id has the "ses_new" prefix —
	// the ids POST /session mints (the SPA draft→first-send materialization
	// path). Withholding that GET withholds the aggregator's cold hydration:
	// no messages.batch / messages.loaded completion can be produced for the
	// session, while the turn's live message.*/part.* events keep flowing on
	// the /event feed — the deterministic e2e encoding of the "completion
	// signal lost on the open connection while live events flow" wedge that
	// commit 439b166's messagesDelivered flip guards (see
	// web/tests/unit/ChatViewNewSessionBlank.test.tsx cells E/E2). Blocks
	// OUTSIDE f.mu (same discipline as agentHoldBlock / the slow sleep), so a
	// held fetch never stalls the /session list, the SSE emit fan-out, or
	// sibling sessions. Off by default; existing fixtures/tests never arm it.
	// Crash-safety: parked GETs are bounded by their request context (see the
	// select in handleSession), and web/global-setup.ts releases any latch a
	// hard-killed run stranded before the next run's first spec.
	newHoldMu    sync.Mutex
	newHoldBlock chan struct{}

	// --- test-only create-hold controls (create-certainty Slice 1) ---
	//
	// While armed (SetCreateMode / POST /fixture/create-hold/arm), the NEXT
	// POST /session commits the session normally (row + session.created emit —
	// exactly the faithful path) and then, instead of responding faithfully:
	//
	//   - CreateCommitThenHoldResponse withholds the response until
	//     ReleaseCreateHold (/fixture/create-hold/release). This is the
	//     DELAYED-RESPONSE loss boundary: upstream COMMITTED and the id can
	//     still reach the worker when released, so worker-side receipt
	//     recovery CAN resolve it (the positive crux).
	//   - CreateCommitThenDropResponse hijacks+closes the connection
	//     (dropResponse). This is the PERMANENTLY-LOST-id boundary: upstream
	//     committed but the worker can NEVER learn the id — recovery must NOT
	//     fabricate one (the negative crux).
	//
	// The mode is ONE-SHOT: the next create consumes it and the mode returns
	// to CreateNormal, so a leaked arm cannot hold a later serial test's
	// second create. The hold blocks OUTSIDE f.mu (newHoldBlock discipline) so
	// a held create never stalls the /session list, the SSE emit fan-out, or
	// sibling requests; parked holds also escape on request-context
	// cancellation.
	//
	// createGen (under f.mu) is the create-operation generation — the sibling
	// of resetGen for the PRE-session window (a create has no session id yet,
	// so the per-session resetGen cannot fence it). A held create captures the
	// generation at commit time; ResetCreateHold bumps it, so a hold released
	// by reset (teardown) delivers a 502 "invalidated" instead of a late id
	// for a session the reset just deleted — "invalidate late responses".
	//
	// createArrivals (under f.mu) counts POST /session arrivals — race-free
	// observability for "exactly one upstream create" / "lookup caused zero
	// creates" assertions. createHeldIDs (under f.mu) records ids minted under
	// a hold/drop mode since arm so ResetCreateHold can delete them and emit
	// session.deleted (aggregator-store-clear discipline, same as the
	// agent-hold reset).
	createHoldMu    sync.Mutex
	createHoldBlock chan struct{}
	// f.mu-guarded:
	createGen      uint64
	createArrivals int
	createHeldIDs  []string

	// --- test-only prompt-hold latch + persistence witness (queue-delivery e2e) ---
	//
	// promptHold parks the NEXT normal-mode prompt_async turn for a session
	// BEFORE simulatePrompt runs (queue-delivery-custody lane): while held,
	// NEITHER the user-message persistence NOR ANY event emission has
	// happened — the exact "daemon claimed custody, upstream has not moved"
	// window the daemon-dispatch e2e must observe. One-shot per arm (the
	// next matching prompt_async consumes the arm); armed for ONE session id
	// so sibling sessions never park. The park happens OUTSIDE f.mu inside
	// the detached prompt_async goroutine (the 204 answers immediately) and
	// is bounded by a FIXTURE-OWNED deadline — never the POST request
	// context (the request already returned) and never a silent delivery:
	// deadline expiry cancels the turn, exactly like reset.
	//
	// Channel-per-arm = generation semantics: every ArmPromptHold mints a
	// fresh done/cancel/parkExit triple, so a stale release/reset from a
	// consumed or reset arm can never cross-talk with a later arm.
	// ResetPromptHold cancels and JOINS (outside the mutex) via parkExit —
	// closed by the parked goroutine when it leaves the park — so a
	// reset/re-arm can never race a still-parked turn from the previous arm.
	// All non-witness fields guarded by promptHoldMu.
	//
	// persistedUserIDs (f.mu-guarded) is the durable-persistence WITNESS:
	// the id of every USER message the fake committed, per session, in
	// order, DUPLICATES PRESERVED — the raw correlation evidence the e2e
	// asserts against (one persisted occurrence per delivered correlation
	// id, independent of any HTTP response). Mirrors the promptArrivalIDs
	// recording pattern; never read by the shipped binary.
	promptHoldMu       sync.Mutex
	promptHoldArmed    bool
	promptHoldSession  string
	promptHoldToken    uint64
	promptHoldDeadline time.Time
	promptHoldDone     chan struct{} // closed by ReleasePromptHold
	promptHoldCancel   chan struct{} // closed by ResetPromptHold
	promptHoldParkExit chan struct{} // closed by the parked goroutine on park exit
	promptHoldHeld     bool          // a turn is parked right now
	promptHoldReleased bool          // release already fired for this arm
	// f.mu-guarded witness:
	persistedUserIDs map[string][]string

	// --- Phase A2 sustained multi-project workload controls (mpworkload.go) ---
	// emitDroppedTotal counts fixture-subscriber overflows (emit's close-on-full
	// fanout default branch) across the fixture's lifetime — the SEPARATE
	// overflow axis the workload accounting reports (dropped_total /
	// dropped_run) so e2e can reconcile emitted vs overflowed without
	// conflating it with application-layer loss. Atomic; never read by the
	// shipped binary.
	emitDroppedTotal uint64
	// mpWLmu guards the workload run registry below (deliberately NOT f.mu:
	// run lifecycle never touches transcript state except via appendMessage /
	// emit, which take f.mu themselves).
	mpWLmu     sync.Mutex
	mpRuns     map[uint64]*mpWorkloadRun
	mpRunSeq   uint64
	mpActiveID uint64
}

// agentHoldSessionID is the dedicated agent-evidence-hold session (lane-6
// composer-hydration e2e). It is NOT seeded by New(): it exists only between
// a /fixture/agent-hold/arm and the matching /fixture/agent-hold/reset, so
// sibling specs in the serial suite never observe it.
const agentHoldSessionID = "agenthold"

type messageWithParts struct {
	Info  map[string]any   `json:"info"`
	Parts []map[string]any `json:"parts"`
}

// PromptAsyncMode selects how the fake's /session/{id}/prompt_async handler
// responds. It models the ambiguous-receipt window the queue recovery contract
// (FIX-QUEUE-STUCK-1) targets: production prompt_async persists the user message
// BEFORE returning 204, so a response loss leaves the queue item stuck in
// `dispatching` with no way to resolve. Test-only: production never switches
// mode (the default PromptAsyncNormal is the faithful path).
type PromptAsyncMode int

const (
	// PromptAsyncNormal is the faithful path: fork the turn, persist the user
	// message via simulatePrompt, and return 204 immediately. The assistant
	// reply arrives over the event stream.
	PromptAsyncNormal PromptAsyncMode = iota
	// PromptAsyncCommitThenDropResponse persists the user message, then DROPS the
	// HTTP response (hijacks + closes the connection without writing a 204). The
	// worker's reverse proxy sees a backend error (not 204), so the browser/queue
	// can never resolve the item. Used by the in-process e2e queue-recovery test
	// (tests/e2e) to prove FIX-QUEUE-STUCK-1's recovery contract end-to-end:
	// after the stale threshold the queue item recovers to terminal `unknown` on
	// the next List(), with NO redispatch (exactly one committed user message).
	PromptAsyncCommitThenDropResponse
	// PromptAsyncRejectBeforeCommit returns an error WITHOUT persisting the user
	// message — the clean-rejection path (OpenCode never received the prompt).
	// Defined for completeness/future tests; not exercised by the recovery slice.
	PromptAsyncRejectBeforeCommit
	// PromptAsyncDelayedPersist returns 204 IMMEDIATELY but persists the user
	// message only after a test-controlled delay (SetPromptAsyncPersistDelay).
	// This models REAL prompt_async semantics faithfully — persistence is async
	// to the 204 (Effect.forkIn) — making the "2xx received, nothing persisted
	// YET" window observable: an exact-ID GET 404s before the delay elapses and
	// 200s after (the send-net-resilience slice-2a reconciler window). Combined
	// with SimulateRestart before the delay elapses, it models the
	// post-restart-404 topology: the in-flight delayed commit VANISHES (the
	// restart's write-ahead never included it) while already-committed messages
	// survive.
	PromptAsyncDelayedPersist
)

// CreateMode selects how the fake's POST /session (create) handler responds
// (create-certainty Slice 1). It models the TWO create loss boundaries the
// recovery contract must keep distinct:
//
//   - delayed-response recovery: upstream committed, response withheld then
//     delivered — retry/recovery CAN resolve the id (hold mode);
//   - permanently-lost upstream id: upstream committed, response dropped —
//     recovery must NEVER fabricate a successful receipt (drop mode).
//
// TEST-ONLY: production never switches mode (CreateNormal is the faithful
// path). Mirrors PromptAsyncMode (sticky setter + one-shot consumption: the
// next create consumes the mode).
type CreateMode int

const (
	// CreateNormal is the faithful path: mint the session, emit
	// session.created, return the session JSON immediately.
	CreateNormal CreateMode = iota
	// CreateCommitThenHoldResponse mints + emits the session, then WITHHOLDS
	// the HTTP response until ReleaseCreateHold / /fixture/create-hold/release
	// (or reset invalidates it). Models the delayed-response boundary.
	CreateCommitThenHoldResponse
	// CreateCommitThenDropResponse mints + emits the session, then DROPS the
	// response (hijack+close). Models the permanently-lost-id boundary: the
	// caller can never observe the id even though upstream committed.
	CreateCommitThenDropResponse
)

// New returns a FakeOpenCode seeded with a small, deterministic dataset: two
// root sessions, one subsession, and a session with a rendered-markdown text
// part plus a completed tool part.
func New() *FakeOpenCode {
	f := &FakeOpenCode{
		messages:       map[string][]messageWithParts{},
		subs:           map[int]chan string{},
		pendingQ:       map[string]string{},
		pendingQReq:    map[string]map[string]any{},
		pendingP:       map[string]map[string]any{},
		archived:       map[string]bool{},
		busy:           map[string]string{},
		resetGen:       map[string]uint64{},
		promptArrivals: map[string]int{},
		mpRuns:         map[uint64]*mpWorkloadRun{},
		// The BOOT incarnation is generation 1 (slice 2b phase 2): the
		// restart-generation counter follows oclife.Lifecycle's convention
		// (New → generation 1, every restart bumps) so a daemon wired to
		// RestartGeneration() can stamp journaled attempts with a NON-ZERO
		// generation — 0 is the "unknown generation" sentinel that can
		// never certify the post-restart causality barrier (fail-closed).
		// Additive and test-only; the SimulateRestart DELTA semantics the
		// DelayedPersist mode relies on are unchanged.
		restartGen: 1,
	}
	now := float64(time.Now().UnixMilli())
	f.sessions = []map[string]any{
		{"id": "demo", "projectID": "proj", "title": "Demo session", "directory": demoDir,
			// Real OpenCode names the session model `id` (not `modelID`).
			"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
			"time":  map[string]any{"created": now - 5000, "updated": now}},
		{"id": "sub", "projectID": "proj", "parentID": "demo", "title": "Subagent: search", "directory": demoDir, "time": map[string]any{"created": now - 3000, "updated": now - 2000}},
		{"id": "other", "projectID": "proj", "title": "Another root", "directory": demoDir, "time": map[string]any{"created": now - 9000, "updated": now - 9000}},
		// Slow-hydration session: a normal root session whose full-message GET is
		// held for a bounded window (see handleSession) so the .chat-content reveal
		// gate's opacity:0 → opacity:1 transition is observable end-to-end by
		// Playwright (web/tests/e2e/reveal-gate.spec.ts). A root (no parentID) so it
		// doesn't perturb demo's hidden-idle-children footer count (smoke.spec.ts).
		{"id": "slow", "projectID": "proj", "title": "Slow hydration", "directory": demoDir,
			"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
			"time":  map[string]any{"created": now - 4000, "updated": now - 4000}},
	}
	f.messages["demo"] = []messageWithParts{
		{
			Info:  map[string]any{"id": "m1", "sessionID": "demo", "role": "user", "time": map[string]any{"created": now - 4800, "completed": now - 4800}},
			Parts: []map[string]any{textPart("m1", "demo", "p1", "Refactor the parser and explain the change.", now-4800)},
		},
		{
			Info: map[string]any{"id": "m2", "sessionID": "demo", "role": "assistant", "agent": "build", "time": map[string]any{"created": now - 4600, "completed": now - 4000},
				"model": map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"}},
			Parts: []map[string]any{
				textPart("m2", "demo", "p2", "Here's the plan:\n\n1. Extract the tokenizer\n2. Add tests\n\n```go\nfunc Parse(s string) (*AST, error) {\n\treturn parse(s)\n}\n```\n\nComplexity is $O(n \\log n)$; over the input:\n\n$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$\n\nEdited src/parser.go:2 accordingly.", now-4600),
				// Reasoning + a few tools so the Activity timeline (grouping, the
				// Thinking row, and the "+N more" collapse) is exercisable.
				{"id": "p2r", "sessionID": "demo", "messageID": "m2", "type": "reasoning",
					"text": "Let me read the tokenizer and the parser entrypoint before editing, then run the existing tests.",
					"time": map[string]any{"start": now - 4580, "end": now - 4560}},
				{"id": "p2a", "sessionID": "demo", "messageID": "m2", "type": "tool", "callID": "c0a", "tool": "grep",
					"state": map[string]any{"status": "completed", "title": "search the codebase",
						"input": map[string]any{"pattern": "func parse"}, "output": "src/parser.go:2\nsrc/tokenizer.go:14",
						"time": map[string]any{"start": now - 4555, "end": now - 4540}}},
				{"id": "p2b", "sessionID": "demo", "messageID": "m2", "type": "tool", "callID": "c0b", "tool": "read",
					"state": map[string]any{"status": "completed", "title": "read parser.go",
						"input": map[string]any{"filePath": "src/parser.go"}, "output": "package main\n\nfunc parse(s string) {}",
						"time": map[string]any{"start": now - 4535, "end": now - 4520}}},
				{"id": "p2c", "sessionID": "demo", "messageID": "m2", "type": "tool", "callID": "c0c", "tool": "read",
					"state": map[string]any{"status": "completed", "title": "read tokenizer.go",
						"input": map[string]any{"filePath": "src/tokenizer.go"}, "output": "package main\n// tokenizer",
						"time": map[string]any{"start": now - 4515, "end": now - 4505}}},
				{
					"id": "p3", "sessionID": "demo", "messageID": "m2", "type": "tool", "callID": "c1", "tool": "edit",
					"state": map[string]any{"status": "completed", "title": "edit parser.go",
						// oldString/newString make ToolPart's edit-contents preview
						// (editDiffLines) render for the e2e lane — web/tests/e2e/
						// tooledit-preview.spec.ts expands this NON-tail row. The new
						// string matches what the earlier p2b read shows for the file.
						"input":  map[string]any{"filePath": "parser.go", "oldString": "func parse() {}", "newString": "func parse(s string) {}"},
						"output": "Applied 1 edit to parser.go",
						// LSP diagnostics OpenCode attaches after an edit (keyed by file).
						"metadata": map[string]any{"diagnostics": map[string]any{
							"parser.go": []map[string]any{
								{"severity": 1, "message": "undefined: parse", "range": map[string]any{"start": map[string]any{"line": 1, "character": 8}}},
							},
						}},
						"time": map[string]any{"start": now - 4500, "end": now - 4400}},
				},
				{
					"id": "p4", "sessionID": "demo", "messageID": "m2", "type": "tool", "callID": "c2", "tool": "task",
					"state": map[string]any{"status": "completed", "title": "search the codebase",
						"metadata": map[string]any{"sessionId": "sub", "parentSessionId": "demo"},
						"input":    map[string]any{"description": "search the codebase", "subagent_type": "general"},
						"output":   "found 3 matches", "time": map[string]any{"start": now - 4300, "end": now - 2100}},
				},
			},
		},
		// A second turn so there are TWO activity groups — the earlier one renders
		// collapsed, only this (last) one expanded by default.
		{
			Info:  map[string]any{"id": "m3", "sessionID": "demo", "role": "user", "time": map[string]any{"created": now - 1800, "completed": now - 1800}},
			Parts: []map[string]any{textPart("m3", "demo", "p5", "Now run the tests.", now-1800)},
		},
		{
			Info: map[string]any{"id": "m4", "sessionID": "demo", "role": "assistant", "agent": "plan", "time": map[string]any{"created": now - 1700, "completed": now - 1200},
				"model": map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"}},
			Parts: []map[string]any{
				{"id": "p6", "sessionID": "demo", "messageID": "m4", "type": "tool", "callID": "c3", "tool": "bash",
					"state": map[string]any{"status": "completed", "title": "go test ./...",
						"input": map[string]any{"command": "go test ./..."}, "output": "ok parser 0.2s; ok tokenizer 0.1s",
						"time": map[string]any{"start": now - 1690, "end": now - 1250}}},
				{"id": "p7", "sessionID": "demo", "messageID": "m4", "type": "tool", "callID": "c4", "tool": "read",
					"state": map[string]any{"status": "completed", "title": "read go.mod",
						"input": map[string]any{"filePath": "go.mod"}, "output": "module demo",
						"time": map[string]any{"start": now - 1245, "end": now - 1240}}},
				textPart("m4", "demo", "p8", "Tests pass.", now-1230),
			},
		},
		// An in-flight turn (no time.completed): a completed reasoning then a
		// RUNNING bash — exercises the running-tool shimmer, the tail item opening
		// by default, and the live streaming caret.
		{
			Info:  map[string]any{"id": "m5", "sessionID": "demo", "role": "user", "time": map[string]any{"created": now - 200, "completed": now - 200}},
			Parts: []map[string]any{textPart("m5", "demo", "p9", "Add a benchmark and run it.", now-200)},
		},
		{
			Info: map[string]any{"id": "m6", "sessionID": "demo", "role": "assistant", "agent": "build", "time": map[string]any{"created": now - 180},
				"model": map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"}},
			Parts: []map[string]any{
				{"id": "p10", "sessionID": "demo", "messageID": "m6", "type": "reasoning",
					"text": strings.Repeat("I'll add a table-driven benchmark next to the parser tests, then run it. "+
						"First I need to check the existing harness, the input fixtures, and the timer setup so the "+
						"numbers are comparable across runs. ", 14),
					"time": map[string]any{"start": now - 175, "end": now - 150}},
				{"id": "p11", "sessionID": "demo", "messageID": "m6", "type": "tool", "callID": "c5", "tool": "bash",
					"state": map[string]any{"status": "running", "title": "go test -bench .",
						"input":  map[string]any{"command": "go test -bench=. -run=^$ ./..."},
						"output": "goos: linux\ngoarch: amd64\nBenchmarkParse-8 \t  ", "time": map[string]any{"start": now - 140}}},
			},
		},
	}
	f.messages["sub"] = []messageWithParts{
		{
			Info:  map[string]any{"id": "sm1", "sessionID": "sub", "role": "assistant", "agent": "general", "time": map[string]any{"created": now - 2900, "completed": now - 2100}},
			Parts: []map[string]any{textPart("sm1", "sub", "sp1", "Searched 12 files, found 3 matches.", now-2900)},
		},
	}
	// Slow-hydration session messages: a few turns so the partial→loaded window is
	// meaningful (the aggregator streams a partial snapshot then fills via deltas).
	// Otherwise a normal transcript — see handleSession for the bounded GET delay.
	f.messages["slow"] = []messageWithParts{
		{
			Info:  map[string]any{"id": "sl1", "sessionID": "slow", "role": "user", "time": map[string]any{"created": now - 3900, "completed": now - 3900}},
			Parts: []map[string]any{textPart("sl1", "slow", "slp1", "Summarize the rollout plan.", now-3900)},
		},
		{
			Info:  map[string]any{"id": "sl2", "sessionID": "slow", "role": "assistant", "agent": "build", "time": map[string]any{"created": now - 3850, "completed": now - 3700}},
			Parts: []map[string]any{textPart("sl2", "slow", "slp2", "Here's the rollout plan in three phases: canary, ramp, full. Each gates on the error budget.", now-3850)},
		},
		{
			Info:  map[string]any{"id": "sl3", "sessionID": "slow", "role": "user", "time": map[string]any{"created": now - 3600, "completed": now - 3600}},
			Parts: []map[string]any{textPart("sl3", "slow", "slp3", "What's the rollback path?", now-3600)},
		},
		{
			Info:  map[string]any{"id": "sl4", "sessionID": "slow", "role": "assistant", "agent": "build", "time": map[string]any{"created": now - 3550, "completed": now - 3400}},
			Parts: []map[string]any{textPart("sl4", "slow", "slp4", "Rollback is automatic: the canary watches the SLO and reverts to the previous image within 60s.", now-3550)},
		},
	}
	// Markdown-hardening session: a self-contained transcript exercising the
	// HTML-escape-as-text policy (feature 2) and the image-proxy rewrite
	// (feature 1). Loaded ONLY by web/tests/e2e/markdown-harden.spec.ts; it is a
	// separate root session so it does not perturb the demo session tree shape
	// other specs assert against.
	f.sessions = append(f.sessions, map[string]any{
		"id": "mdhard", "projectID": "proj", "title": "Markdown hardening", "directory": demoDir,
		"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
		"time":  map[string]any{"created": now - 6000, "updated": now - 6000},
	})
	f.messages["mdhard"] = []messageWithParts{
		{
			Info:  map[string]any{"id": "mh1", "sessionID": "mdhard", "role": "user", "time": map[string]any{"created": now - 6000, "completed": now - 6000}},
			Parts: []map[string]any{textPart("mh1", "mdhard", "mhp1", "Show me the report tags and an external image.", now-6000)},
		},
		{
			Info: map[string]any{"id": "mh2", "sessionID": "mdhard", "role": "assistant", "agent": "build", "time": map[string]any{"created": now - 5900, "completed": now - 5800},
				"model": map[string]any{"providerID": "fake", "modelID": "dummy", "variant": "default"}},
			Parts: []map[string]any{
				textPart("mh2", "mdhard", "mhp2",
					"Here is a custom report block and an external diagram:\n\n"+
						"<report>\nstatus: ok\n</report>\n\n"+
						"The tag <vh-solara> is also unsupported HTML.\n\n"+
						"![architecture diagram](https://example.com/diagram.png)\n\n"+
						"And some normal **bold** text with `inline code`.",
					now-5900),
			},
		},
	}
	// Mermaid session: a self-contained transcript exercising the inline diagram
	// + full-viewport overlay (MermaidViewer). Loaded ONLY by
	// web/tests/e2e/mermaid.spec.ts; separate root session so it does not perturb
	// the demo session tree shape other specs assert against.
	f.sessions = append(f.sessions, map[string]any{
		"id": "mermaid", "projectID": "proj", "title": "Mermaid diagrams", "directory": demoDir,
		"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
		"time":  map[string]any{"created": now - 6100, "updated": now - 6100},
	})
	f.messages["mermaid"] = []messageWithParts{
		{
			Info:  map[string]any{"id": "mm1", "sessionID": "mermaid", "role": "user", "time": map[string]any{"created": now - 6100, "completed": now - 6100}},
			Parts: []map[string]any{textPart("mm1", "mermaid", "mmp1", "Show me the deploy flow as a diagram.", now-6100)},
		},
		{
			Info: map[string]any{"id": "mm2", "sessionID": "mermaid", "role": "assistant", "agent": "build", "time": map[string]any{"created": now - 6000, "completed": now - 5900},
				"model": map[string]any{"providerID": "fake", "modelID": "dummy", "variant": "default"}},
			Parts: []map[string]any{
				textPart("mm2", "mermaid", "mmp2",
					"Here is the deploy flow:\n\n"+
						"```mermaid\ngraph TD\n    A[Start] --> B{Decision}\n    B -->|Yes| C[Run]\n    B -->|No| D[Skip]\n    C --> E[End]\n    D --> E\n```\n\n"+
						"That is the deploy flow.",
					now-6000),
			},
		},
	}
	// Edit-preview session: a self-contained transcript exercising the edit
	// contents preview's replaceAll meta header (ToolPart editDiffLines).
	// Loaded ONLY by web/tests/e2e/tooledit-preview.spec.ts; separate root
	// session so it does not perturb the demo session tree shape other specs
	// assert against (same isolation pattern as mdhard/mermaid above).
	f.sessions = append(f.sessions, map[string]any{
		"id": "editpvw", "projectID": "proj", "title": "Edit previews", "directory": demoDir,
		"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
		"time":  map[string]any{"created": now - 6200, "updated": now - 6200},
	})
	f.messages["editpvw"] = []messageWithParts{
		{
			Info:  map[string]any{"id": "ep1", "sessionID": "editpvw", "role": "user", "time": map[string]any{"created": now - 6200, "completed": now - 6200}},
			Parts: []map[string]any{textPart("ep1", "editpvw", "epp1", "Rename the pool helper everywhere.", now-6200)},
		},
		{
			Info: map[string]any{"id": "ep2", "sessionID": "editpvw", "role": "assistant", "agent": "build", "time": map[string]any{"created": now - 6150, "completed": now - 6100},
				"model": map[string]any{"providerID": "fake", "modelID": "dummy", "variant": "default"}},
			Parts: []map[string]any{
				// A many-match replace: replaceAll drives the "replaces every
				// match" meta line, and multi-line old/new exercise the per-line
				// class mapping (4 del + 4 add rows).
				{
					"id": "epp2", "sessionID": "editpvw", "messageID": "ep2", "type": "tool", "callID": "ec1", "tool": "edit",
					"state": map[string]any{"status": "completed", "title": "edit pool.go",
						"input": map[string]any{"filePath": "src/db/pool.go", "replaceAll": true,
							"oldString": "c, err := acquire()\nif err != nil {\n\treturn err\n}",
							"newString": "c, err := get()\nif err != nil {\n\treturn err\n}"},
						"output": "Replaced 4 matches in src/db/pool.go",
						"time":   map[string]any{"start": now - 6140, "end": now - 6110}},
				},
			},
		},
	}
	// Assistant-run session: ONE logical assistant turn that OpenCode split into
	// TWO assistant message rows — after a long `task` tool round-trip the model
	// continued in a NEW row, and both rows carry the SAME message-level
	// `parentID` (the user row aru1; upstream stamps parentID = lastUser.id on
	// every loop iteration). Loaded ONLY by web/tests/e2e/assistant-run.spec.ts
	// (the mounted unit tests build their rows in memory and never read this
	// seed); a separate root session so it does not perturb the demo session
	// tree shape other specs assert against (same isolation pattern as
	// mdhard/mermaid/editpvw above). PURELY ADDITIVE, and the FIRST fixture
	// whose assistant Info carries a message-level parentID: the SPA's run
	// grouping (web/src/components/chat/assistantRun.ts) is the only membership
	// authority — this seed only reproduces the upstream row shape,
	// schema-accurately:
	//   - step-start carries NO time (StepStartPart has none upstream);
	//   - step-finish tokens use the NESTED cache shape and carry `total` on
	//     purpose — the Step chip must surface explicit buckets only, never a
	//     top-level sum (the pre-grouping label summed every numeric top-level
	//     field, `total` included, skipped the nested cache map, and read
	//     951,260 for arf1);
	//   - row elapsed is info.time.created -> info.time.completed: ara1 spans
	//     4900ms (5s), ara2 spans 1000ms (1s).
	f.sessions = append(f.sessions, map[string]any{
		"id": "rungrp", "projectID": "proj", "title": "Assistant run", "directory": demoDir,
		"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
		"time":  map[string]any{"created": now - 7000, "updated": now - 7000},
	})
	f.messages["rungrp"] = []messageWithParts{
		{
			Info:  map[string]any{"id": "aru1", "sessionID": "rungrp", "role": "user", "time": map[string]any{"created": now - 6900, "completed": now - 6900}},
			Parts: []map[string]any{textPart("aru1", "rungrp", "arup1", "Find where the parser fails on nested comments, then summarize.", now-6900)},
		},
		{
			// Row 1 of the run: step-start (no time), reasoning, a long `task`
			// tool round-trip, step-finish with nested-cache tokens.
			Info: map[string]any{"id": "ara1", "sessionID": "rungrp", "role": "assistant", "agent": "build", "parentID": "aru1",
				"finish": "tool-calls",
				"model":  map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"},
				"cost":   0.0121,
				"tokens": map[string]any{"total": 949630, "input": 1234, "output": 340, "reasoning": 56,
					"cache": map[string]any{"read": 900000, "write": 48000}},
				"time": map[string]any{"created": now - 6800, "completed": now - 1900}},
			Parts: []map[string]any{
				{"id": "ars1", "sessionID": "rungrp", "messageID": "ara1", "type": "step-start", "snapshot": map[string]any{}},
				{"id": "arr1", "sessionID": "rungrp", "messageID": "ara1", "type": "reasoning",
					"text": "The failure is probably in the comment lexer; I will have a subagent search the parser tests while I read the tokenizer.",
					"time": map[string]any{"start": now - 6790, "end": now - 6700}},
				{"id": "art1", "sessionID": "rungrp", "messageID": "ara1", "type": "tool", "callID": "arc0", "tool": "task",
					"state": map[string]any{"status": "completed", "title": "search the codebase",
						"input":  map[string]any{"description": "search the codebase", "subagent_type": "general"},
						"output": "found 3 matches",
						"time":   map[string]any{"start": now - 6690, "end": now - 2100}}},
				{"id": "arf1", "sessionID": "rungrp", "messageID": "ara1", "type": "step-finish", "reason": "tool-calls", "snapshot": map[string]any{},
					"tokens": map[string]any{"total": 949630, "input": 1234, "output": 340, "reasoning": 56,
						"cache": map[string]any{"read": 900000, "write": 48000}}},
			},
		},
		{
			// Row 2 of the run (the continuation): after the task tool returned
			// the model kept going in a NEW assistant row — same parentID.
			Info: map[string]any{"id": "ara2", "sessionID": "rungrp", "role": "assistant", "agent": "build", "parentID": "aru1",
				"finish": "stop",
				"model":  map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"},
				"cost":   0.0024,
				"tokens": map[string]any{"total": 2020, "input": 900, "output": 120, "reasoning": 0,
					"cache": map[string]any{"read": 1000, "write": 0}},
				"time": map[string]any{"created": now - 1850, "completed": now - 850}},
			Parts: []map[string]any{
				{"id": "ars2", "sessionID": "rungrp", "messageID": "ara2", "type": "step-start", "snapshot": map[string]any{}},
				{"id": "arr2", "sessionID": "rungrp", "messageID": "ara2", "type": "reasoning",
					"text": "The subagent found the failing case; the context is heavy, so I will compress before the final summary.",
					"time": map[string]any{"start": now - 1840, "end": now - 1780}},
				{"id": "arc1", "sessionID": "rungrp", "messageID": "ara2", "type": "tool", "callID": "arc1c", "tool": "compress",
					"state": map[string]any{"status": "completed", "title": "compress",
						"input":  map[string]any{"unified": "2 percent", "path": []string{}},
						"output": "ok",
						"time":   map[string]any{"start": now - 1770, "end": now - 1200}}},
				{"id": "arf2", "sessionID": "rungrp", "messageID": "ara2", "type": "step-finish", "reason": "stop", "snapshot": map[string]any{},
					"tokens": map[string]any{"total": 2020, "input": 900, "output": 120, "reasoning": 0,
						"cache": map[string]any{"read": 1000, "write": 0}}},
			},
		},
		// A SECOND user turn followed by a plain single-row answer — the common
		// [step-start, text, step-finish] shape (Step chips inline around the
		// prose, no Activity group). Gives the session two user turns so the
		// desktop turn navigator renders (it needs >1), which the e2e uses to
		// prove the run did not add a turn. The answer row carries parentID aru2
		// (a single-row run) and spans 500ms.
		{
			Info:  map[string]any{"id": "aru2", "sessionID": "rungrp", "role": "user", "time": map[string]any{"created": now - 800, "completed": now - 800}},
			Parts: []map[string]any{textPart("aru2", "rungrp", "arup2", "Thanks — what should I fix first?", now-800)},
		},
		{
			Info: map[string]any{"id": "ara3", "sessionID": "rungrp", "role": "assistant", "agent": "build", "parentID": "aru2",
				"finish": "stop",
				"model":  map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"},
				"time":   map[string]any{"created": now - 700, "completed": now - 200}},
			Parts: []map[string]any{
				{"id": "ars3", "sessionID": "rungrp", "messageID": "ara3", "type": "step-start", "snapshot": map[string]any{}},
				textPart("ara3", "rungrp", "arx3", "Fix the comment lexer first: it never closes a nested block.", now-700),
				{"id": "arf3", "sessionID": "rungrp", "messageID": "ara3", "type": "step-finish", "reason": "stop", "snapshot": map[string]any{},
					"tokens": map[string]any{"input": 2100, "output": 64, "reasoning": 12, "cache": map[string]any{"read": 0, "write": 8192}}},
			},
		},
	}
	// Opt-in heavy session for benchmarking: VH_BENCH_MESSAGES=N seeds a "bench"
	// session with N complex messages (markdown + code + tool calls + diffs).
	if n, _ := strconv.Atoi(os.Getenv("VH_BENCH_MESSAGES")); n > 0 {
		f.sessions = append(f.sessions, map[string]any{
			"id": "bench", "title": "Benchmark (" + strconv.Itoa(n) + " msgs)",
			"directory": demoDir, "time": map[string]any{"created": now - 8000, "updated": now},
		})
		f.messages["bench"] = buildBenchMessages(n, now)
	}
	// Opt-in step → message shapes: VH_FIXTURE_STEP_HIERARCHY=1 adds the
	// "stephier" session (see buildStepHierarchyMessages). Off by default, so
	// every default consumer of New() — the aggregator tests, tests/e2e, the
	// fixtureserver and the serial Playwright lane — serves exactly the seeds
	// above. It is read HERE rather than by a launcher so that no launcher has
	// to forward it; placed before the baseline snapshot so /fixture/reset
	// restores this seed too.
	if os.Getenv("VH_FIXTURE_STEP_HIERARCHY") == "1" {
		f.sessions = append(f.sessions, map[string]any{
			"id": "stephier", "projectID": "proj", "title": "Step hierarchy", "directory": demoDir,
			"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
			"time":  map[string]any{"created": now - 3120000, "updated": now - 955000},
		})
		f.messages["stephier"] = buildStepHierarchyMessages(now)
	}
	// Opt-in user-row shapes: VH_FIXTURE_SYNTHETIC_USER=1 adds the "synthuser"
	// session (see buildSyntheticUserMessages). Off by default for the same
	// reason as the step hierarchy seed: every default consumer of New()
	// serves exactly the seeds above. Read HERE rather than by a launcher so
	// that no launcher has to forward it; placed before the baseline snapshot
	// so /fixture/reset restores this seed too.
	if os.Getenv("VH_FIXTURE_SYNTHETIC_USER") == "1" {
		f.sessions = append(f.sessions, map[string]any{
			"id": "synthuser", "projectID": "proj", "title": "Synthetic user rows", "directory": demoDir,
			"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
			"time":  map[string]any{"created": now - 2400000, "updated": now - 1496000},
		})
		f.messages["synthuser"] = buildSyntheticUserMessages(now)
	}
	// Snapshot the seeded messages so /fixture/reset can restore the baseline
	// transcript between serial e2e tests (stall/prompt turns otherwise accumulate
	// across iterations and skew the follow-to-tail geometry the suite asserts).
	f.baseline = map[string][]messageWithParts{}
	for sid, msgs := range f.messages {
		f.baseline[sid] = append([]messageWithParts(nil), msgs...)
	}
	return f
}

// buildBenchMessages creates n alternating user/assistant messages; assistants
// carry markdown + a fenced code block, a completed tool call, and a unified
// diff — the realistic mix that stresses server-render + the message list.
func buildBenchMessages(n int, now float64) []messageWithParts {
	out := make([]messageWithParts, 0, n)
	for i := 0; i < n; i++ {
		t := now - float64((n-i)*1000)
		if i%2 == 0 {
			id := fmt.Sprintf("bu%d", i)
			out = append(out, messageWithParts{
				Info:  map[string]any{"id": id, "sessionID": "bench", "role": "user", "time": map[string]any{"created": t, "completed": t}},
				Parts: []map[string]any{textPart(id, "bench", "bup"+strconv.Itoa(i), fmt.Sprintf("Message %d: optimize the tokenizer and add a test for `Parse`.", i), t)},
			})
			continue
		}
		id := fmt.Sprintf("ba%d", i)
		agent := "build"
		if i%6 == 1 {
			agent = "plan"
		} else if i%6 == 3 {
			agent = "general"
		}
		code := fmt.Sprintf("```go\nfunc tokenize%d(s string) []Token {\n\tvar out []Token\n\tfor _, r := range s {\n\t\tout = append(out, Token{R: r})\n\t}\n\treturn out // pass %d\n}\n```", i, i)
		out = append(out, messageWithParts{
			Info: map[string]any{"id": id, "sessionID": "bench", "role": "assistant", "agent": agent,
				"time": map[string]any{"created": t, "completed": t + 400}, "cost": 0.0021,
				"tokens": map[string]any{"input": 1800 + i, "output": 240, "cache": map[string]any{"read": 900, "write": 0}}},
			Parts: []map[string]any{
				textPart(id, "bench", "bap"+strconv.Itoa(i), fmt.Sprintf("Step %d — here's the change:\n\n- extract `tokenize`\n- cover edge cases\n\n%s\n\nEdited src/parser.go:%d accordingly.", i, code, i), t),
				{
					"id": "bt" + strconv.Itoa(i), "sessionID": "bench", "messageID": id, "type": "tool", "callID": "bc" + strconv.Itoa(i), "tool": "edit",
					"state": map[string]any{"status": "completed", "title": fmt.Sprintf("edit parser.go (#%d)", i),
						"input":  map[string]any{"file": "parser.go"},
						"output": fmt.Sprintf("@@ -%d,3 +%d,4 @@\n func Parse(s string) (*AST, error) {\n-\treturn parse(s)\n+\ttok := tokenize%d(s)\n+\treturn parse(tok)\n }", i, i, i),
						"time":   map[string]any{"start": t + 100, "end": t + 200}},
				},
				{
					"id": "bsh" + strconv.Itoa(i), "sessionID": "bench", "messageID": id, "type": "tool", "callID": "bsc" + strconv.Itoa(i), "tool": "bash",
					"state": map[string]any{"status": "completed", "title": "go test ./...",
						"input":  map[string]any{"command": "go test ./..."},
						"output": "ok  \tparser\t0.01" + strconv.Itoa(i%9) + "s", "time": map[string]any{"start": t + 250, "end": t + 350}},
				},
			},
		})
	}
	return out
}

func textPart(msgID, sessionID, partID, text string, t float64) map[string]any {
	return map[string]any{
		"id": partID, "sessionID": sessionID, "messageID": msgID, "type": "text",
		"text": text, "time": map[string]any{"start": t, "end": t},
	}
}

// buildStepHierarchyMessages seeds the opt-in "stephier" session
// (VH_FIXTURE_STEP_HIERARCHY=1): a deterministic mock of the step → message
// shapes the chat transcript shows for multi-step assistant runs, so a
// before/after comparison never needs a real transcript. It reproduces SHAPE,
// not content: the part field shapes mirror the rungrp seed (step-start
// carries no time; step-finish tokens use the nested cache shape and carry
// `total`), row elapsed is info.time.created -> info.time.completed, and every
// assistant row is settled (time.completed), so no row renders as in flight.
//
// Six turns, sixteen messages, ten assistant rows:
//   - A: one run of five rows that share parentID shu1. Rows 1-4 are
//     [step-start, reasoning, tool ×3, step-finish] — boxed Step bars inside
//     the Activity rail, twelve tool rows. Row 5 is
//     [step-start, reasoning, text, step-finish] — inline Step chip, Thinking,
//     prose, finish chip: the step → message transition.
//   - B: one row with TWO step pairs; its last chip carries the row's elapsed
//     for both steps.
//   - C: [step-start, text, step-finish] — a plain answer.
//   - D: [step-start, reasoning, tool, tool, text, step-finish] — prose after
//     tool rows inside one row.
//   - E: [step-start, reasoning, text, tool, text, tool, text, step-finish] —
//     prose interleaved with tool rows.
//   - E′: [step-start, reasoning, tool, tool, text, tool, text, step-finish] —
//     prose after tool rows, then prose again after a tool row.
//
// All prose is synthetic. Token and time values are chosen so the chip labels
// render like real ones (for example "in 3.1k · out 85 · reasoning 42 · cache
// read 50k · elapsed 9s").
func buildStepHierarchyMessages(now float64) []messageWithParts {
	const sid = "stephier"
	// tok mirrors the nested-cache token shape of the rungrp seed; `total` is
	// the sum of every bucket.
	tok := func(in, out, reasoning, cacheRead, cacheWrite int) map[string]any {
		return map[string]any{"total": in + out + reasoning + cacheRead + cacheWrite, "input": in, "output": out, "reasoning": reasoning,
			"cache": map[string]any{"read": cacheRead, "write": cacheWrite}}
	}
	part := func(id, mid, typ string, fields map[string]any) map[string]any {
		p := map[string]any{"id": id, "sessionID": sid, "messageID": mid, "type": typ}
		for k, v := range fields {
			p[k] = v
		}
		return p
	}
	stepStart := func(mid string, n int) map[string]any {
		return part(fmt.Sprintf("%ss%d", mid, n), mid, "step-start", map[string]any{"snapshot": map[string]any{}})
	}
	stepFinish := func(mid string, n int, reason string, t map[string]any) map[string]any {
		return part(fmt.Sprintf("%sf%d", mid, n), mid, "step-finish",
			map[string]any{"reason": reason, "snapshot": map[string]any{}, "tokens": t})
	}
	reasoning := func(mid string, n int, body string, start, end float64) map[string]any {
		return part(fmt.Sprintf("%sr%d", mid, n), mid, "reasoning",
			map[string]any{"text": body, "time": map[string]any{"start": start, "end": end}})
	}
	// The title is the model's summary of the call; the input is what the tool
	// row shows as its subject. Fast tools take 100 ms, so their row reads
	// "0.1s" as in real transcripts; a grep that carries a path shows the
	// open-in-code-view button, as a real call with a path does.
	tool := func(mid string, n int, name, title string, input map[string]any, output string, start, end float64) map[string]any {
		return part(fmt.Sprintf("%st%d", mid, n), mid, "tool", map[string]any{
			"callID": "call_" + mid + "_t" + strconv.Itoa(n), "tool": name,
			"state": map[string]any{"status": "completed", "title": title, "input": input, "output": output,
				"time": map[string]any{"start": start, "end": end}}})
	}
	text := func(mid string, n int, body string, t float64) map[string]any {
		return textPart(mid, sid, fmt.Sprintf("%sx%d", mid, n), body, t)
	}
	user := func(id, body string, t float64) messageWithParts {
		return messageWithParts{
			Info:  map[string]any{"id": id, "sessionID": sid, "role": "user", "time": map[string]any{"created": t, "completed": t}},
			Parts: []map[string]any{textPart(id, sid, id+"p", body, t)},
		}
	}
	// assistant: cost and tokens are the row's own figures, as upstream reports
	// them (the run header shows the head row's); parts follow in order.
	assistant := func(id, parentID, finish string, cost float64, rowTok map[string]any, created, completed float64, parts ...map[string]any) messageWithParts {
		return messageWithParts{
			Info: map[string]any{"id": id, "sessionID": sid, "role": "assistant", "agent": "build", "parentID": parentID,
				"finish": finish,
				"model":  map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"},
				"cost":   cost, "tokens": rowTok,
				"time": map[string]any{"created": created, "completed": completed}},
			Parts: parts,
		}
	}
	// File paths are relative to the demo project dir, as in the other seeds.
	const lexer, lexerTests = "src/lexer/tokenizer.go", "src/lexer/lexer_test.go"

	// Turn A — the multi-step case: one run, five rows, prose only in the last.
	audit := strings.Join([]string{
		"The audit is done: four steps, twelve tool calls, and one real defect. The tokenizer never pops the block-comment stack when a `*/` closes a nested opener, so every later position is off by the width of that comment.",
		"",
		"## Where the two directions diverge",
		"",
		"- **Forward scans** call `scanBlockComment` from `tokenizer.go:141` and trust the returned `pos` without checking the stack depth.",
		"- **Backward scans** (rename, jump-to-definition) recompute the position from the token table, so they stay correct and the two disagree.",
		"- **Nested openers** push a frame in `scanComment`, but the closer in `skipBlock` pops only one frame.",
		"- **String literals** are fine: `//` inside quotes is consumed by `scanString` before the comment lexer runs.",
		"",
		"## Suggested order of fixes",
		"",
		"1. Make `skipBlock` pop until the depth is zero (two lines, one new test).",
		"2. Assert the depth in `scanBlockComment`, so the drift fails loudly.",
		"3. Rename `scanComment` to `scanLineComment`; the name hides that it never handles blocks.",
		"4. Only then touch the string lexer, which is correct but under-tested.",
	}, "\n")
	turnA := []messageWithParts{
		user("shu1", "Audit the tokenizer's comment handling and tell me what to fix first.", now-3120000),
		assistant("sha1", "shu1", "tool-calls", 0.0121, tok(38600, 120, 1900, 39000, 0), now-3110000, now-3070000,
			stepStart("sha1", 1),
			reasoning("sha1", 1, "Start with the comment lexer: find where block comments are opened and closed, then list the lexer files.", now-3109000, now-3078000),
			tool("sha1", 1, "grep", "Find the comment helpers",
				map[string]any{"pattern": "scanComment|skipBlock|/\\*"},
				lexer+":88: func scanComment\n"+lexer+":141: func skipBlock\n"+lexerTests+":20", now-3077000, now-3076900),
			tool("sha1", 2, "glob", "List the lexer and parser files",
				map[string]any{"pattern": "src/{lexer,parser}/**/*.go"},
				lexer+"\n"+lexerTests+"\nsrc/parser/parser.go", now-3076500, now-3076400),
			tool("sha1", 3, "grep", "Find the tokenizer entry point",
				map[string]any{"pattern": "func (t \\*Tokenizer) (Next|Scan)", "path": "src/lexer"},
				lexer+":30: func (t *Tokenizer) Next", now-3076000, now-3075900),
			stepFinish("sha1", 1, "tool-calls", tok(39000, 114, 1900, 0, 0))),
		assistant("sha2", "shu1", "tool-calls", 0.0031, tok(5800, 69, 200, 39000, 0), now-3069000, now-3061000,
			stepStart("sha2", 1),
			reasoning("sha2", 1, "Read the two functions; the bug is probably in how skipBlock counts the closing delimiter.", now-3068000, now-3065000),
			tool("sha2", 1, "read", "Read the tokenizer", map[string]any{"filePath": lexer}, "… 212 lines …", now-3064900, now-3064800),
			tool("sha2", 2, "read", "Read the tokenizer tests", map[string]any{"filePath": lexerTests}, "… 96 lines …", now-3064400, now-3064300),
			tool("sha2", 3, "read", "Read the position helper", map[string]any{"filePath": "src/lexer/position.go"}, "… 41 lines …", now-3063900, now-3063800),
			stepFinish("sha2", 1, "tool-calls", tok(5800, 69, 200, 39000, 0))),
		assistant("sha3", "shu1", "tool-calls", 0.0074, tok(12000, 132, 7100, 88000, 0), now-3060000, now-3018000,
			stepStart("sha3", 1),
			reasoning("sha3", 1, "The closing branch pops one frame regardless of depth. Run the lexer tests to see which cases fail before changing anything.", now-3059000, now-3026000),
			tool("sha3", 1, "bash", "Run the lexer tests",
				map[string]any{"command": "go test ./src/lexer/... -run 'Comment|Block|Nested' -count=1 2>&1 | tail -n 40"},
				"FAIL  lexer   0.31s\n--- FAIL: TestNestedBlockComment (0.00s)\n--- FAIL: TestPositionAfterComment (0.00s)", now-3025000, now-3021400),
			tool("sha3", 2, "grep", "Find the failing tests",
				map[string]any{"pattern": "TestNestedBlockComment|TestPositionAfterComment"},
				lexerTests+":57: func TestNestedBlockComment\n"+lexerTests+":83: func TestPositionAfterComment", now-3021300, now-3021200),
			tool("sha3", 3, "glob", "Find other position helpers",
				map[string]any{"pattern": "src/**/position*.go"},
				"src/lexer/position.go\nsrc/parser/position.go", now-3020800, now-3020700),
			stepFinish("sha3", 1, "tool-calls", tok(12000, 132, 7100, 88000, 0))),
		assistant("sha4", "shu1", "tool-calls", 0.0022, tok(3100, 85, 42, 50000, 0), now-3017000, now-3008000,
			stepStart("sha4", 1),
			reasoning("sha4", 1, "One last read of the failing test, then I can write it up.", now-3016000, now-3015000),
			tool("sha4", 1, "read", "Read the nested-comment test", map[string]any{"filePath": lexerTests}, "… lines 57-82 …", now-3014900, now-3014800),
			tool("sha4", 2, "grep", "Find the pop site", map[string]any{"pattern": "depth--", "path": "src/lexer"}, lexer+":167: \tdepth--", now-3014400, now-3014300),
			tool("sha4", 3, "bash", "Count the affected call sites", map[string]any{"command": "rg -n 'skipBlock\\(' src | wc -l"}, "3", now-3013900, now-3013800),
			stepFinish("sha4", 1, "tool-calls", tok(3100, 85, 42, 50000, 0))),
		assistant("sha5", "shu1", "stop", 0.0098, tok(1200, 640, 18, 64000, 0), now-3007000, now-2955000,
			stepStart("sha5", 1),
			reasoning("sha5", 1, "Write up the finding: the cause, why forward and backward scans disagree, and the order of fixes.", now-3006000, now-2965000),
			text("sha5", 1, audit, now-2956000),
			stepFinish("sha5", 1, "stop", tok(1200, 640, 18, 64000, 0))),
	}

	// Turn B — two step pairs in ONE row.
	turnB := []messageWithParts{
		user("shu2", "Rename scanComment to scanLineComment and update every call site.", now-2800000),
		assistant("shb1", "shu2", "stop", 0.0041, tok(10600, 306, 1164, 42000, 0), now-2790000, now-2776000,
			stepStart("shb1", 1),
			reasoning("shb1", 1, "Find the definition and the call sites before renaming.", now-2789000, now-2785000),
			tool("shb1", 1, "read", "Read the definition", map[string]any{"filePath": lexer}, "… lines 88-104 …", now-2784900, now-2784800),
			stepFinish("shb1", 1, "tool-calls", tok(8200, 96, 1100, 12000, 0)),
			stepStart("shb1", 2),
			reasoning("shb1", 2, "Three call sites, all in the lexer package. One edit covers them.", now-2783000, now-2780000),
			tool("shb1", 2, "edit", "Rename the function",
				map[string]any{"filePath": lexer, "oldString": "func scanComment(", "newString": "func scanLineComment("},
				"ok", now-2779000, now-2778900),
			stepFinish("shb1", 2, "stop", tok(2400, 210, 64, 30000, 0))),
	}

	// Turn C — a plain answer.
	turnC := []messageWithParts{
		user("shu3", "In one sentence: what does the tokenizer do with a // inside a string literal?", now-2500000),
		assistant("shc1", "shu3", "stop", 0.0016, tok(9400, 380, 0, 20000, 0), now-2490000, now-2487000,
			stepStart("shc1", 1),
			text("shc1", 1, "It treats it as text: `scanString` consumes the whole literal before the comment lexer runs, so the `//` never starts a comment.", now-2487500),
			stepFinish("shc1", 1, "stop", tok(9400, 380, 0, 20000, 0))),
	}

	// Turn D — prose after tool rows, inside one row.
	drift := strings.Join([]string{
		"The drift comes from the comment-skipping loop, not from the token table.",
		"",
		"- `skipBlock` advances `pos` by the comment's raw length, but a `*/` that closes two openers is counted once.",
		"- Every token after that point inherits the error, so rename and jump-to-definition disagree with the forward scan.",
		"- The fix is to pop the stack in a loop and to assert that the depth is zero when the loop exits.",
	}, "\n")
	turnD := []messageWithParts{
		user("shu4", "Why does the reported position drift after a nested block comment, and how should it be fixed?", now-2200000),
		assistant("shd1", "shu4", "stop", 0.0053, tok(15000, 410, 940, 41000, 0), now-2190000, now-2178000,
			stepStart("shd1", 1),
			reasoning("shd1", 1, "Confirm the pop site and read the failing test, then answer in one pass.", now-2189000, now-2183000),
			tool("shd1", 1, "grep", "Find the pop site", map[string]any{"pattern": "depth--", "path": "src/lexer"}, lexer+":167: \tdepth--", now-2182900, now-2182800),
			tool("shd1", 2, "read", "Read the nested-comment test", map[string]any{"filePath": lexerTests}, "… lines 57-82 …", now-2182400, now-2182300),
			text("shd1", 1, drift, now-2179000),
			stepFinish("shd1", 1, "stop", tok(15000, 410, 940, 41000, 0))),
	}

	// Turn E — prose interleaved with tool rows.
	turnE := []messageWithParts{
		user("shu5", "Check how the string lexer handles a trailing backslash and report each change as you go.", now-1900000),
		assistant("she1", "shu5", "stop", 0.0112, tok(30000, 1900, 3300, 96000, 12000), now-1890000, now-1835000,
			stepStart("she1", 1),
			reasoning("she1", 1, "Locate the escape branch first.", now-1889000, now-1884000),
			text("she1", 1, "I'll check how the string lexer handles a trailing backslash before changing anything.", now-1883000),
			tool("she1", 1, "grep", "Find the escape branch", map[string]any{"pattern": "case '\\\\\\\\':"}, lexer+":230: \tcase '\\\\':", now-1882000, now-1881900),
			text("she1", 2, "The escape branch reads one character past the closing quote when a literal ends in a backslash. I'll patch the loop itself.", now-1880000),
			tool("she1", 2, "edit", "Stop at the closing quote",
				map[string]any{"filePath": lexer, "oldString": "for i := p.pos; i <= len(src); i++ {", "newString": "for i := p.pos; i < len(src); i++ {"},
				"ok", now-1879000, now-1878900),
			text("she1", 3, "Fixed: the loop now stops at the quote and the backslash branch consumes exactly two characters. `go test ./src/lexer/...` passes.", now-1840000),
			stepFinish("she1", 1, "stop", tok(30000, 1900, 3300, 96000, 12000))),
	}

	// Turn E′ — tool rows, then prose, then a tool row, then prose.
	turnE2 := []messageWithParts{
		user("shu6", "Move the comment-skipping loop into its own function and summarize the risk.", now-1000000),
		assistant("she2", "shu6", "stop", 0.0089, tok(21000, 1500, 2600, 71000, 0), now-990000, now-955000,
			stepStart("she2", 1),
			reasoning("she2", 1, "The loop is self-contained, so the move is mechanical: read both sites, then edit.", now-989000, now-981000),
			tool("she2", 1, "read", "Read the tokenizer", map[string]any{"filePath": lexer}, "… lines 150-180 …", now-980900, now-980800),
			tool("she2", 2, "read", "Read the parser call site", map[string]any{"filePath": "src/parser/parser.go"}, "… lines 40-52 …", now-980400, now-980300),
			text("she2", 1, "The loop is self-contained, so the move is mechanical: one new function and three call sites. I'll edit the call sites next.", now-979000),
			tool("she2", 3, "edit", "Extract the loop",
				map[string]any{"filePath": lexer, "oldString": "for p.pos < len(src) && src[p.pos] == '/' {", "newString": "if ok := p.skipComments(); ok {"},
				"ok", now-978000, now-977900),
			text("she2", 2, "Done. The risk is small but real: `skipBlock` still pops only one frame per `*/`, so a nested comment keeps drifting until that is fixed separately.", now-956000),
			stepFinish("she2", 1, "stop", tok(21000, 1500, 2600, 71000, 0))),
	}

	out := turnA
	for _, turn := range [][]messageWithParts{turnB, turnC, turnD, turnE, turnE2} {
		out = append(out, turn...)
	}
	return out
}

// buildSyntheticUserMessages seeds the opt-in "synthuser" session
// (VH_FIXTURE_SYNTHETIC_USER=1): a deterministic mock of the two user-row
// shapes a transcript has once upstream wrote text the operator never typed,
// so a UI before/after comparison never needs a real stored session. Upstream
// flags such a part with `synthetic: true` (session/reminders.ts,
// session/compaction.ts, tool/plan.ts) and omits the key on a part the
// operator typed. It reproduces SHAPE, not content:
//
//   - A MIXED row: the operator's text, a `file` part (the upstream FilePart
//     fields) and a flagged reminder expansion.
//   - An INJECTED-ONLY row: one flagged text part, the auto-compaction
//     followup, and nothing the operator typed.
//
// Each is followed by a settled single-row assistant answer (the plain
// [step-start, text, step-finish] shape), so no row renders as in flight and
// each user turn reads as a finished turn.
func buildSyntheticUserMessages(now float64) []messageWithParts {
	const sid = "synthuser"
	// authored is a text part the operator typed: no `synthetic` key.
	authored := func(partID, msgID, body string, t float64) map[string]any {
		return textPart(msgID, sid, partID, body, t)
	}
	// injected is a text part upstream wrote on a user row: flagged, as the
	// stored session carries it.
	injected := func(partID, msgID, body string, t float64) map[string]any {
		p := textPart(msgID, sid, partID, body, t)
		p["synthetic"] = true
		return p
	}
	user := func(id string, t float64, parts ...map[string]any) messageWithParts {
		return messageWithParts{
			Info:  map[string]any{"id": id, "sessionID": sid, "role": "user", "time": map[string]any{"created": t, "completed": t}},
			Parts: parts,
		}
	}
	// The row and its finish chip carry the same figures, as in the stephier
	// plain answer; `total` is the sum of every bucket.
	tok := map[string]any{"total": 9780, "input": 9400, "output": 380, "reasoning": 0,
		"cache": map[string]any{"read": 20000, "write": 0}}
	// assistant is a settled single-row answer.
	assistant := func(id, parentID, body string, created, completed float64) messageWithParts {
		return messageWithParts{
			Info: map[string]any{"id": id, "sessionID": sid, "role": "assistant", "agent": "build", "parentID": parentID,
				"finish": "stop",
				"model":  map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"},
				"cost":   0.0016, "tokens": tok,
				"time": map[string]any{"created": created, "completed": completed}},
			Parts: []map[string]any{
				{"id": id + "s1", "sessionID": sid, "messageID": id, "type": "step-start", "snapshot": map[string]any{}},
				textPart(id, sid, id+"x1", body, created+500),
				{"id": id + "f1", "sessionID": sid, "messageID": id, "type": "step-finish", "reason": "stop", "snapshot": map[string]any{},
					"tokens": tok},
			},
		}
	}
	return []messageWithParts{
		// Turn 1 — the mixed row: authored text, a file part, a flagged
		// expansion.
		user("syu1", now-2400000,
			authored("syu1p", "syu1", "Summarize the open risks in the lexer and check them against the attached notes.", now-2400000),
			map[string]any{"id": "syu1f", "sessionID": sid, "messageID": "syu1", "type": "file", "mime": "text/plain", "filename": "notes.txt",
				"url":    "data:text/plain;base64,TGV4ZXIgYXVkaXQgbm90ZXM=",
				"source": map[string]any{"type": "file", "path": "notes.txt"}},
			injected("syu1r", "syu1", "Plan mode has ended: the next run is a build run.\n\nA plan file exists at plan/lexer.md. You should execute on the plan defined within it", now-2400000)),
		assistant("sya1", "syu1", "Two risks stand out: nested block comments still drift the tokenizer's position, and the string-literal edge case the notes mention has no test. The notes match the code on the first point and are outdated on the second.", now-2399000, now-2396000),
		// Turn 2 — the injected-only row: the auto-compaction followup.
		user("syu2", now-1500000,
			injected("syu2c", "syu2", "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.", now-1500000)),
		assistant("sya2", "syu2", "No further steps. The lexer audit is complete, so tell me which fix to apply first.", now-1499000, now-1496000),
	}
}

// SeedFlatSessions is a MEASUREMENT-ONLY helper (used by tests/e2e tunnel-gate
// probe) that appends n flat root sessions under demoDir so the daemon's cold
// detail snapshot scales with session count — reproducing the large-dir payload
// shape (N session rows + N computed gate entries, 0 messages) without a real
// opencode DB. Each row carries the fields a real session row serializes
// (id/projectID/title/directory/model/time) so the per-row byte cost is
// realistic. It does NOT seed messages (the detail snapshot bottleneck is the
// session+gate volume, not message parts — per the delivery-proof
// subtree-open-hang study). New sessions are picked up by the aggregator's
// tree-reconcile poll and/or the live /event session.created fan-out below.
func (f *FakeOpenCode) SeedFlatSessions(n int) {
	if n <= 0 {
		return
	}
	f.mu.Lock()
	now := float64(time.Now().UnixMilli())
	for i := 0; i < n; i++ {
		f.counter++
		s := map[string]any{
			"id": fmt.Sprintf("ses_scale_%d", f.counter), "projectID": "proj",
			"title":     "Scale session " + fmt.Sprintf("%d", f.counter),
			"directory": demoDir,
			"model":     map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
			"time":      map[string]any{"created": now - float64(f.counter), "updated": now},
		}
		f.sessions = append(f.sessions, s)
	}
	f.mu.Unlock()
	// No live emit: the per-dir aggregator hydrates from GET /session at creation,
	// which returns f.sessions authoritatively. Bulk emits would overflow the
	// default aggregator's buffered /event subscriber channel (close-on-full) and
	// are unnecessary for the measurement shape (sessions + computed gate).
}

// SeedDeepTreeSessions appends a DEEP session tree (1 root + nChildren direct
// children + nGrandchildren buried under the first child) under demoDir. Unlike
// SeedFlatSessions (all roots → frontier == full dir), a deep tree has a STRICT
// frontier subset: with no session loaded, the frontier = roots = {root} only;
// the direct children and grandchildren are buried (collapsed) and omitted from
// the partial detail frame. This lets the through-tunnel partial-frame test
// demonstrate the frontier reduction engaging end-to-end (scope_len << full-dir,
// frame ≤300 KB), which the flat all-roots fixture cannot. Measurement helper
// only: append, no live emit (same close-on-full rationale as SeedFlatSessions).
func (f *FakeOpenCode) SeedDeepTreeSessions(nChildren, nGrandchildren int) {
	if nChildren <= 0 {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	now := float64(time.Now().UnixMilli())
	mk := func(parent, title string) map[string]any {
		f.counter++
		s := map[string]any{
			"id": fmt.Sprintf("ses_deep_%d", f.counter), "projectID": "proj",
			"title": title, "directory": demoDir,
			"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
			"time":  map[string]any{"created": now - float64(f.counter), "updated": now},
		}
		if parent != "" {
			s["parentID"] = parent
		}
		return s
	}
	root := mk("", "Deep root")
	f.sessions = append(f.sessions, root)
	rootID := root["id"].(string)
	var firstChildID string
	for i := 0; i < nChildren; i++ {
		c := mk(rootID, "Deep child "+fmt.Sprintf("%d", i))
		f.sessions = append(f.sessions, c)
		if i == 0 {
			firstChildID = c["id"].(string)
		}
	}
	for i := 0; i < nGrandchildren; i++ {
		f.sessions = append(f.sessions, mk(firstChildID, "Deep grandchild "+fmt.Sprintf("%d", i)))
	}
}

// MultiProjectSpec are the workload volume knobs for SeedMultiProject — the
// Phase-A1 multi-project contention fixture (measurement infrastructure only;
// see docs/checkpoints/2026-09-18-multi-project-tunnel-contention.md). Every knob
// is a size/count control on STATIC seeded transcripts: deterministic ids,
// deterministic content, deterministic timestamps (fixed epoch base), so two
// seedings with the same spec produce byte-identical data. A live event-rate
// knob is deliberately NOT included — the demand classes this fixture exists
// to measure (cold open, warm re-open, re-snapshot burst, bulk-vs-small) are
// snapshot/bootstrap shapes, and live streaming is already drivable via the
// existing simulatePrompt path when a later slice needs it.
type MultiProjectSpec struct {
	Projects        int // distinct project directories to populate (/work/mproj0..N-1)
	SessionsPerProj int // ordinary root sessions per project (small text parts only)
	BulkSessions    int // extra sessions per project, each carrying one BulkPartBytes part
	TurnsPerSession int // completed user→assistant turns per ordinary session
	SmallPartBytes  int // exact text length of each ordinary assistant part
	BulkPartBytes   int // exact text length of each bulk session's single large part
}

// DefaultMultiProjectSpec is the Phase-A1 e2e default: 7 projects (the
// operator's reported tab count), 3 ordinary + 2 bulk sessions per project
// (one bulk stream per measured route so direct/tunnel bulk probes both start
// message-cold), 6 turns/session of 2 KiB text (≈12 KiB accumulated assistant
// text per session — the "tens of KB" streaming-scale class), and one ~600 KiB
// poorly-compressible bulk part per bulk session (under the 1 MiB per-part
// cap; large enough to dominate a loopback transfer).
func DefaultMultiProjectSpec() MultiProjectSpec {
	return MultiProjectSpec{
		Projects:        7,
		SessionsPerProj: 3,
		BulkSessions:    2,
		TurnsPerSession: 6,
		SmallPartBytes:  2048,
		BulkPartBytes:   600_000,
	}
}

// mpEpochBase is the fixed timestamp base for all multi-project seeding.
// Deterministic (NOT time.Now) so the same spec always yields identical JSON.
const mpEpochBase = float64(1_750_000_000_000)

// SeedMultiProject populates N genuinely distinct project directories with
// deterministic session/message data — the multi-project substrate the
// Phase-A1 contention measurement drives (removes the single-demoDir
// concentration limitation: every project dir gets REAL sessions, not the
// synthetic placeholder). MEASUREMENT/TEST helper only: appends to f.sessions
// / f.messages under the lock, no live emit (same close-on-full rationale as
// SeedFlatSessions). Sessions land in their own directory scope; the
// consolidated demoDir listing is unchanged (handleSessionRoot filters by
// directory).
//
// ID scheme (a stable contract the e2e measurement derives session ids from;
// pinned by pkg/fixtures/multiproject_test.go):
//
//	dir i        → /work/mproj<i>
//	ordinary s   → mp<i>_s<j>      (j = 0..SessionsPerProj-1)
//	bulk s       → mp<i>_b<k>      (k = 0..BulkSessions-1)
//	message m    → <sid>_u<t> / <sid>_a<t>   (user / assistant, t = 1..turns)
//	part p       → <msgid>_p<x>
//
// Bulk part content is deterministic pseudo-random base64 (poorly
// compressible — the wire keeps moving real bytes through z=1 gzip64), seeded
// per (project, bulk index) with a fixed math/rand source: identical
// in-process run-to-run (what the determinism unit test asserts);
// cross-Go-version sequence stability is not guaranteed and not needed.
//
// Returns the populated directory list (may be shorter than spec.Projects if
// knobs were clamped to 0).
func (f *FakeOpenCode) SeedMultiProject(spec MultiProjectSpec) []string {
	if spec.Projects <= 0 {
		return nil
	}
	if spec.SessionsPerProj < 0 {
		spec.SessionsPerProj = 0
	}
	if spec.BulkSessions < 0 {
		spec.BulkSessions = 0
	}
	if spec.TurnsPerSession < 1 {
		spec.TurnsPerSession = 1
	}
	if spec.SmallPartBytes < 1 {
		spec.SmallPartBytes = 1
	}
	if spec.BulkPartBytes < 1 {
		spec.BulkPartBytes = 1
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	dirs := make([]string, 0, spec.Projects)
	for i := 0; i < spec.Projects; i++ {
		dir := fmt.Sprintf("/work/mproj%d", i)
		dirs = append(dirs, dir)
		proj := fmt.Sprintf("mproj%d", i)
		for j := 0; j < spec.SessionsPerProj; j++ {
			sid := fmt.Sprintf("mp%d_s%d", i, j)
			created := mpEpochBase - float64((i+1)*(j+2))*60_000
			f.sessions = append(f.sessions, map[string]any{
				"id": sid, "projectID": proj, "title": "Multi project " + strconv.Itoa(i) + " session " + strconv.Itoa(j),
				"directory": dir,
				"model":     map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
				"time":      map[string]any{"created": created, "updated": created + float64(spec.TurnsPerSession)*2_000},
			})
			f.messages[sid] = mpOrdinaryTranscript(sid, spec)
		}
		for b := 0; b < spec.BulkSessions; b++ {
			sid := fmt.Sprintf("mp%d_b%d", i, b)
			created := mpEpochBase - float64((i+1)*(b+2))*60_000
			f.sessions = append(f.sessions, map[string]any{
				"id": sid, "projectID": proj, "title": "Multi project " + strconv.Itoa(i) + " bulk " + strconv.Itoa(b),
				"directory": dir,
				"model":     map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
				"time":      map[string]any{"created": created, "updated": created + 2_000},
			})
			f.messages[sid] = mpBulkTranscript(sid, i, b, spec)
		}
	}
	return dirs
}

// mpOrdinaryTranscript builds TurnsPerSession completed user→assistant turns
// for one ordinary session. User parts are small (SmallPartBytes/4, clamped
// to [128, 1024]); assistant parts are EXACTLY SmallPartBytes of
// deterministic prose-like filler. Times ascend deterministically from
// mpEpochBase.
func mpOrdinaryTranscript(sid string, spec MultiProjectSpec) []messageWithParts {
	userBytes := spec.SmallPartBytes / 4
	if userBytes < 128 {
		userBytes = 128
	}
	if userBytes > 1024 {
		userBytes = 1024
	}
	out := make([]messageWithParts, 0, spec.TurnsPerSession*2)
	for t := 1; t <= spec.TurnsPerSession; t++ {
		tc := mpEpochBase + float64(t)*1_000
		uid := fmt.Sprintf("%s_u%d", sid, t)
		aid := fmt.Sprintf("%s_a%d", sid, t)
		out = append(out, messageWithParts{
			Info:  map[string]any{"id": uid, "sessionID": sid, "role": "user", "time": map[string]any{"created": tc, "completed": tc}},
			Parts: []map[string]any{textPart(uid, sid, uid+"_p1", mpExactText("user turn "+strconv.Itoa(t)+" of "+sid, userBytes), tc)},
		})
		out = append(out, messageWithParts{
			Info: map[string]any{"id": aid, "sessionID": sid, "role": "assistant", "agent": "build",
				"time": map[string]any{"created": tc + 100, "completed": tc + 900}},
			Parts: []map[string]any{
				textPart(aid, sid, aid+"_p1", mpExactText("assistant turn "+strconv.Itoa(t)+" of "+sid, spec.SmallPartBytes), tc+100),
			},
		})
	}
	return out
}

// mpBulkTranscript builds one small user message + one assistant message whose
// SINGLE text part is EXACTLY BulkPartBytes of deterministic pseudo-random
// base64 — poorly compressible so a z=1 gzip64 snapshot still moves ~real
// bytes on the wire (repeated prose would deflate ~10-1000x and hollow out
// the bulk-vs-small contrast).
func mpBulkTranscript(sid string, projectIdx, bulkIdx int, spec MultiProjectSpec) []messageWithParts {
	tc := mpEpochBase
	uid := sid + "_u1"
	aid := sid + "_a1"
	return []messageWithParts{
		{
			Info:  map[string]any{"id": uid, "sessionID": sid, "role": "user", "time": map[string]any{"created": tc, "completed": tc}},
			Parts: []map[string]any{textPart(uid, sid, uid+"_p1", "stream the large artifact", 24)},
		},
		{
			Info: map[string]any{"id": aid, "sessionID": sid, "role": "assistant", "agent": "build",
				"time": map[string]any{"created": tc + 100, "completed": tc + 5_000}},
			Parts: []map[string]any{
				textPart(aid, sid, aid+"_p1", mpBulkText(projectIdx, bulkIdx, spec.BulkPartBytes), tc+100),
			},
		},
	}
}

// mpExactText returns EXACTLY n bytes of deterministic, compressible,
// prose-like ASCII (prefix + repeated filler, byte-truncated). All-ASCII so
// byte truncation never splits a rune.
func mpExactText(prefix string, n int) string {
	if n <= 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString(prefix)
	const filler = "deterministic filler sentence for the multi-project contention fixture; "
	for b.Len() < n {
		b.WriteString(filler)
	}
	s := b.String()
	if len(s) > n {
		s = s[:n]
	}
	return s
}

// mpBulkText returns EXACTLY n chars of deterministic base64 (pseudo-random
// bytes from a fixed-seed math/rand keyed by (projectIdx, bulkIdx), encoded,
// truncated to n). Base64 of random bytes survives gzip at ~full size.
func mpBulkText(projectIdx, bulkIdx, n int) string {
	if n <= 0 {
		return ""
	}
	encLen := ((n + 3) / 4) * 4
	raw := make([]byte, encLen/4*3)
	rng := rand.New(rand.NewSource(int64(0xC0FFEE) + int64(projectIdx)*1009 + int64(bulkIdx)))
	_, _ = rng.Read(raw) // math/rand Read never errors
	s := base64.StdEncoding.EncodeToString(raw)
	if len(s) > n {
		s = s[:n]
	}
	return s
}

// SetPromptAsyncMode overrides the prompt_async response mode. TEST-ONLY: the
// shared fixture defaults to PromptAsyncNormal (the faithful path). The e2e
// queue-recovery test (tests/e2e) switches to CommitThenDropResponse to model
// the ambiguous-receipt window. The fixture is concurrent, so the mode is
// mutex-guarded.
func (f *FakeOpenCode) SetPromptAsyncMode(mode PromptAsyncMode) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.promptAsyncMode = mode
}

// PromptAsyncMode returns the current prompt_async response mode.
func (f *FakeOpenCode) PromptAsyncModeNow() PromptAsyncMode {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.promptAsyncMode
}

// SetPromptAsyncPersistDelay sets the DelayedPersist commit delay (TEST-ONLY).
// Zero (the default) means PromptAsyncDelayedPersist commits as fast as the
// goroutine can run — set a real delay to open the observable 404→200 window.
// The fixture is concurrent, so the delay is mutex-guarded; the delay is
// CAPTURED at arrival time (under the same f.mu hold as the mode read), so a
// later Set does not race an in-flight deferred commit's sleep.
func (f *FakeOpenCode) SetPromptAsyncPersistDelay(d time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.promptPersistDelay = d
}

// SimulateRestart models an OpenCode process restart (TEST-ONLY): it bumps
// the whole-fake restart generation and clears every session's busy marker
// (a restarted OpenCode comes back idle). Effects, by design:
//
//   - COMMITTED user messages survive (they are the durable store);
//   - in-flight DelayedPersist commits VANISH — the deferred commit checks
//     the generation it captured at arrival and no-ops if a restart
//     intervened (the un-flushed write-ahead-log-entry model), so the exact-ID
//     GET 404s forever for that id;
//   - nothing else is cleared: sessions, messages, and counters keep their
//     identities across the restart (the fake has no separate "cold store"
//     to wipe; the vanish semantics above are the only restart effect the
//     slice-2a tests rely on).
//
// This is the post-restart-404 scenario hook: prompt_async already answered
// 204, the crash happens before the async persist commits, and after the
// restart the correlation id provably maps to nothing.
func (f *FakeOpenCode) SimulateRestart() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.restartGen++
	f.busy = map[string]string{}
}

// SetCreateMode arms the create-hold mode consumed by the NEXT POST /session
// (one-shot; see CreateMode). TEST-ONLY: the default CreateNormal is the
// faithful path and no shipped code calls this. Arming the hold mode installs
// a fresh release latch (stale-latch hygiene mirrors handleFixtureNewHoldArm);
// arming drop or normal releases any stale latch.
func (f *FakeOpenCode) SetCreateMode(mode CreateMode) {
	f.releaseCreateHoldLatch()
	if mode == CreateCommitThenHoldResponse {
		f.createHoldMu.Lock()
		f.createHoldBlock = make(chan struct{})
		f.createHoldMu.Unlock()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.createMode = mode
}

// CreateModeNow returns the currently armed create mode (post-one-shot
// consumption it is back to CreateNormal).
func (f *FakeOpenCode) CreateModeNow() CreateMode {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.createMode
}

// CreateArrivals returns the total POST /session arrival count — the
// race-free observable for "exactly one upstream create" and "the recovery
// lookup caused ZERO creates" assertions. TEST-ONLY.
func (f *FakeOpenCode) CreateArrivals() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.createArrivals
}

// releaseCreateHoldLatch closes any installed create-hold latch and disarms
// it. Idempotent. Closing wakes every held create at once.
func (f *FakeOpenCode) releaseCreateHoldLatch() {
	f.createHoldMu.Lock()
	ch := f.createHoldBlock
	f.createHoldBlock = nil
	f.createHoldMu.Unlock()
	if ch != nil {
		close(ch)
	}
}

// ReleaseCreateHold releases the create hold: held creates re-check the
// create-generation and (absent a reset) deliver their withheld session JSON,
// so the id finally reaches the caller — the delayed-response recovery
// boundary. Idempotent (no-op when not held). TEST-ONLY.
func (f *FakeOpenCode) ReleaseCreateHold() {
	f.releaseCreateHoldLatch()
}

// ResetCreateHold is the serial-suite hygiene teardown for the create-hold
// controls. Ordering matters: the create-generation is bumped and the held
// sessions deleted UNDER f.mu BEFORE the latch closes, so a woken hold always
// observes the new generation and answers 502 "invalidated" instead of
// delivering a late id for a session this reset just removed. It also:
//   - returns the mode to CreateNormal (disarms a pending one-shot arm);
//   - unblocks every held create (latch close);
//   - deletes the sessions minted under hold/drop since arm (rows, messages,
//     busy, archived, resetGen) and emits session.deleted for each so the
//     AGGREGATOR store forgets them too (same info-envelope shape as the
//     agent-hold reset);
//
// TEST-ONLY. After this, sibling specs observe a clean fixture (no held
// requests, no stray sessions, faithful mode).
func (f *FakeOpenCode) ResetCreateHold() {
	f.mu.Lock()
	f.createMode = CreateNormal
	f.createGen++
	held := append([]string(nil), f.createHeldIDs...)
	f.createHeldIDs = nil
	del := make(map[string]bool, len(held))
	for _, id := range held {
		del[id] = true
	}
	filtered := f.sessions[:0]
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); !del[id] {
			filtered = append(filtered, s)
		}
	}
	f.sessions = filtered
	for _, id := range held {
		delete(f.messages, id)
		delete(f.busy, id)
		delete(f.archived, id)
		delete(f.resetGen, id)
	}
	f.mu.Unlock()
	// Bump-before-close: every woken hold now reads the NEW generation and
	// invalidates its late response.
	f.releaseCreateHoldLatch()
	for _, id := range held {
		// Same info-envelope shape as the agent-hold reset (TranslatorV1's
		// session.deleted arm parses {"info":{"id":...}}).
		f.emit("session.deleted", map[string]any{"info": map[string]any{"id": id}})
	}
}

// ArmReconcileGetBlock arms the test-only exact-GET blocker: while armed, every
// GET /session/:sid/message/:mid blocks until ReleaseReconcileGetBlock is called.
// TEST-ONLY and OFF BY DEFAULT — existing fixtures/tests never arm it, so their
// behavior is unchanged. Idempotent: arming when already armed is a no-op (the
// existing sentinel stays). Used by the e2e reconcile in-flight-guard test to
// hold the first reconcile pass's GET mid-flight so concurrent passes can be
// shown to be single-flighted by the Server's queueReconcileInFlight guard.
func (f *FakeOpenCode) ArmReconcileGetBlock() {
	f.reconcileGetHookMu.Lock()
	defer f.reconcileGetHookMu.Unlock()
	if f.reconcileGetBlock == nil {
		f.reconcileGetBlock = make(chan struct{})
	}
}

// ReleaseReconcileGetBlock unblocks every exact-GET held by a prior
// ArmReconcileGetBlock and disarms the blocker (subsequent GETs do not block
// until Arm is called again). Idempotent (no-op when not armed). Closing (not
// nil-then-race) is what unblocks all receivers at once.
func (f *FakeOpenCode) ReleaseReconcileGetBlock() {
	f.reconcileGetHookMu.Lock()
	ch := f.reconcileGetBlock
	f.reconcileGetBlock = nil
	f.reconcileGetHookMu.Unlock()
	if ch != nil {
		close(ch)
	}
}

// ReconcileGetCount returns the number of exact message-GETs
// (GET /session/:sid/message/:mid) observed since the fake was created.
// Race-free (atomic). Used by the e2e in-flight-guard test (delta-based, since
// the shared cluster fake accumulates GETs across the package) to assert exactly
// one GET occurred under concurrent reconcile passes.
func (f *FakeOpenCode) ReconcileGetCount() int64 {
	return atomic.LoadInt64(&f.reconcileGetCount)
}

// MessagesBeforeCount returns the number of backward-cursor message-list GETs
// (GET /session/:sid/message?before=...) observed since the fake was created.
// Race-free (atomic). Used by the OF1 oversized-floor boundary-demand e2e to
// assert the D-trigger's remote fetch actually fired (count advanced by
// exactly one) and the anti-misfire invariant (count frozen while the walk
// still has resident-local older messages). Delta-based: the shared cluster
// fake accumulates GETs across the serial package.
func (f *FakeOpenCode) MessagesBeforeCount() int64 {
	return atomic.LoadInt64(&f.messagesBeforeCount)
}

// UserMessageCount returns the number of committed user messages for a session.
// It reads the fake's in-memory message store (the same store simulatePrompt
// and commitUserMessage append to), so it reflects what OpenCode has durably
// recorded regardless of whether any HTTP response reached the caller. Used by
// the e2e queue-recovery test to prove NO redispatch occurred (recovery must
// never re-issue the prompt, so exactly one user message is committed).
func (f *FakeOpenCode) UserMessageCount(sessionID string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, m := range f.messages[sessionID] {
		if role, _ := m.Info["role"].(string); role == "user" {
			n++
		}
	}
	return n
}

// ActiveEventSubs returns the number of currently-active /event SSE subscribers
// (one per aggregator that has opened its always-on event tail to this fake).
// It is a read-only test-only observability seam: f.subs is managed solely by
// handleEvent's subscribe/unsub, so this reads existing state with NO behavior
// change — it lets a regression test deterministically confirm a per-directory
// aggregator's /event connection was accepted by the fake (the exact antecedent
// for the teardown-SSE-hang bound, pkg/web/server_aggregators.go aggFor→RunManaged). Mirrors
// the f.mu-guarded read pattern of UserMessageCount above.
func (f *FakeOpenCode) ActiveEventSubs() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.subs)
}

// PromptArrivals returns the number of POST /session/:id/prompt_async calls
// observed for sessionID (the route /vh/send forwards through
// agg.Client().Prompt). TEST-ONLY observability for the P7 Slice 3 e2e: a
// CAS-bearing /vh/send blocked in Store.WaitAbortSettling has not reached
// prompt_async, so this stays at its pre-await value until the gate opens and
// the fresh CAS forwards — the race-free "zero during the await, exactly one on
// release" signal. Reads existing state under f.mu; no behavior change. Mirrors
// the UserMessageCount read pattern.
func (f *FakeOpenCode) PromptArrivals(sessionID string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.promptArrivals[sessionID]
}

// RestartGeneration returns the whole-fake restart generation — the
// incarnation counter SimulateRestart bumps (TEST-ONLY observability, slice
// 2b phase 2). The e2e custody tests wire the worker web server's
// OpenCode-generation provider to this counter so the daemon-side
// post-restart barrier classification observes simulated restarts exactly
// as it observes real lifecycle generations in production. Reads existing
// state under f.mu; no behavior change.
func (f *FakeOpenCode) RestartGeneration() uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.restartGen
}

// PromptArrivalMessageIDs returns the messageID of every prompt_async
// arrival for sessionID, in arrival order (TEST-ONLY observability; see
// promptArrivalIDs). Mirrors the f.mu-guarded read pattern of PromptArrivals.
func (f *FakeOpenCode) PromptArrivalMessageIDs(sessionID string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.promptArrivalIDs[sessionID]...)
}

// EmitSessionBusy emits a LIVE session.status busy for sessionID through the
// fake's real /event stream (the authoritative new-turn path the reducer's
// NormSessionStatus arm consumes → markTurnRunningLocked → TurnRunning).
// TEST-ONLY deterministic control seam for the P7 Slice 3 e2e: unlike [[stall]]
// (which sleeps 5s then auto-idles via the deferred session.idle) or
// [[perm]]/[[ask]] (which arm a pending question/permission blocker that
// independently makes the session non-sendable), this produces a STABLE busy
// window with no competing terminal and no side effects — so the abort-settle
// gate stays closed until EmitSessionTerminal releases it, with no race against
// a 5s stall timer or a pending-blocker CAS failure. It is test-infra only: it
// calls the existing unexported emit (no change to emit itself) and is never
// reached by the shipped binary.
func (f *FakeOpenCode) EmitSessionBusy(sessionID string) {
	f.emit("session.status", map[string]any{
		"sessionID": sessionID, "status": map[string]any{"type": "busy"},
	})
}

// EmitSessionRetry emits a LIVE session.status retry for sessionID through
// the fake's real /event stream, seeding the aggregator store's
// ActivityRetry (the only retry-activity source besides a hydrate from
// /session/status). Sibling of EmitSessionBusy (same TEST-ONLY contract:
// deterministic, sticky, no side effects; never reached by the shipped
// binary) added for the S3 fleet-status descendant-retry proof. Like every
// session.status emit, the fake mirrors the status into its /session/status
// busy map (type "retry"), so the aggregator's periodic status reconcile
// PRESERVES the retry instead of clearing it — the property that makes a
// sticky retry deterministic for e2e polling.
func (f *FakeOpenCode) EmitSessionRetry(sessionID string) {
	f.emit("session.status", map[string]any{
		"sessionID": sessionID, "status": map[string]any{"type": "retry"},
	})
}

// EmitSessionTerminal emits a turn-TERMINAL event (session.idle or
// session.error) for sessionID through the fake's real /event stream. It is the
// deterministic P7 Slice 3 release seam: the event propagates fixture /event →
// worker aggregator → Store.Apply, where session.idle / session.error route to
// settleTerminalLocked (open the fail-closed abort gate + wake any /vh/send
// consumer awaiting it). session.idle also clears activity to idle (the fresh
// CAS passes → forward); session.error clears activity to error (the fresh CAS
// fails → 409). Using this instead of sleeping for the ~5s settle timer keeps
// the e2e deterministic and the consumer's event-driven WaitAbortSettling the
// proof. eventName MUST be "session.idle" or "session.error". TEST-ONLY: calls
// the existing unexported emit; no behavior change; never reached by the binary.
func (f *FakeOpenCode) EmitSessionTerminal(sessionID, eventName string) {
	f.emit(eventName, map[string]any{"sessionID": sessionID})
}

// PlantInflightAssistantForTest persists an UNCOMPLETED assistant message
// (no time.completed, one finished reasoning part) on sessionID and emits its
// message.updated through the real /event stream. It is the P1-API-007
// process-death model: the turn's assistant row exists durably (a later
// GET /session/:sid/message re-serves it — exactly how real OpenCode re-serves
// a restart-killed row forever), but NO terminal for it will ever arrive from
// the fake. Pair with SilentClearBusyForTest to model the restarted instance
// authoritatively reporting the session not-busy. Returns the message id.
// TEST-ONLY seam: built from the existing appendMessage/emit primitives; the
// shipped binary never reaches it.
func (f *FakeOpenCode) PlantInflightAssistantForTest(sessionID string) string {
	now := float64(time.Now().UnixMilli())
	f.mu.Lock()
	f.counter++
	mid := fmt.Sprintf("planted_a%d", f.counter)
	f.mu.Unlock()
	part := map[string]any{
		"id": mid + "_p1", "sessionID": sessionID, "messageID": mid, "type": "reasoning",
		"text": "Half-finished reasoning…", "time": map[string]any{"start": now, "end": now},
	}
	info := map[string]any{
		"id": mid, "sessionID": sessionID, "role": "assistant", "time": map[string]any{"created": now},
	}
	f.appendMessage(sessionID, messageWithParts{Info: info, Parts: []map[string]any{part}})
	f.emit("message.updated", map[string]any{"info": info})
	f.emit("message.part.updated", map[string]any{"part": part})
	return mid
}

// SilentClearBusyForTest removes sessionID from the fake's /session/status
// busy map WITHOUT emitting any event. It models the post-restart reality of
// P1-API-007: the restarted OpenCode instance reports the session not-busy on
// the next statuses fetch, while the turn it was killed running never gets a
// terminal. Combined with PlantInflightAssistantForTest, the aggregate store
// sees exactly the defect state: uncompleted newest assistant + authoritative
// not-busy → the interrupted-marker sweep's firing condition. TEST-ONLY.
func (f *FakeOpenCode) SilentClearBusyForTest(sessionID string) {
	f.mu.Lock()
	delete(f.busy, sessionID)
	f.mu.Unlock()
}

// commitUserMessage persists a single user message for a session and returns
// the allocated counter. It is the "commit" half of the
// CommitThenDropResponse mode: the user turn is durably recorded (exactly what
// real OpenCode does before returning 204), but the caller never sees a
// response. Single lock acquisition makes the commit atomic with the counter
// allocation. Does NOT emit events or start an assistant turn — the dispatch is
// considered lost, so no assistant reply streams.
//
// messageID mirrors real OpenCode's caller-id-wins prompt_async contract
// (input.messageID ?? MessageID.ascending()): when the caller supplies a
// non-empty, msg_-prefixed id (vh-solara's queue correlation id, Slice 5), the
// user message is persisted with that EXACT id so a later
// GET /session/:sid/message/:mid finds it. Empty → the fake mints its own u%n
// (the pre-Slice-5 path).
func (f *FakeOpenCode) commitUserMessage(sessionID, text, messageID string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.commitUserMessageLocked(sessionID, text, messageID)
}

// commitUserMessageLocked is the lock-free core of commitUserMessage; caller
// MUST hold f.mu. Split out so the DelayedPersist fence can validate the
// arrival generations and append in ONE continuous critical section.
func (f *FakeOpenCode) commitUserMessageLocked(sessionID, text, messageID string) int {
	now := float64(time.Now().UnixMilli())
	f.counter++
	n := f.counter
	userID := messageID
	if userID == "" {
		userID = fmt.Sprintf("u%d", n)
	}
	upID := fmt.Sprintf("up%d", n)
	userInfo := map[string]any{"id": userID, "sessionID": sessionID, "role": "user",
		"time": map[string]any{"created": now, "completed": now}}
	userPart := textPart(userID, sessionID, upID, text, now)
	f.messages[sessionID] = append(f.messages[sessionID],
		messageWithParts{Info: userInfo, Parts: []map[string]any{userPart}})
	// Witness (test-only): the delayed/commit paths persist under the same
	// caller-id-wins contract — record them identically to appendMessage.
	f.recordPersistedUserLocked(sessionID, userID)
	return n
}

// commitUserMessageIfGensMatch is the DelayedPersist goroutine's
// generation-fenced commit: the arrival-captured restart AND reset
// generations are re-read UNDER THE SAME f.mu hold as the append, so no
// reset/restart can interleave between the check and the commit. (Review F1
// on defer-delayedpersist-resetgen-fence: checking under one hold and
// appending under a second leaves a window where handleFixtureReset — which
// restores the baseline, bumps resetGen, and collects its message.removed set
// under f.mu — completes between the two, and the stale append then lands in
// the restored transcript with NO removal event covering it.) Returns whether
// the commit landed.
func (f *FakeOpenCode) commitUserMessageIfGensMatch(sessionID, text, messageID string, arrivalRestartGen, arrivalResetGen uint64) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.restartGen != arrivalRestartGen || f.resetGen[sessionID] != arrivalResetGen {
		return false // restarted and/or reset while the delay elapsed: discard
	}
	f.commitUserMessageLocked(sessionID, text, messageID)
	return true
}

// dropResponse simulates a lost HTTP response by hijacking and immediately
// closing the underlying connection WITHOUT writing a valid status line. The
// worker's reverse proxy then observes a backend error (not 204), modeling the
// network-drop / browser-crash / timeout scenario the queue recovery contract
// targets. If the response writer is not hijackable, it falls back to a 502 so
// the caller still observes an error outcome (never 204).
func (f *FakeOpenCode) dropResponse(w http.ResponseWriter) {
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "fixture: response dropped (no hijack)", http.StatusBadGateway)
		return
	}
	conn, _, err := hj.Hijack()
	if err != nil {
		http.Error(w, "fixture: hijack failed", http.StatusInternalServerError)
		return
	}
	// Closing without writing a status line forces the proxy's read to error.
	_ = conn.Close()
}

// Handler returns the HTTP handler for the fake OpenCode API.
func (f *FakeOpenCode) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/session", f.handleSessionRoot)
	mux.HandleFunc("/session/status", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		out := map[string]any{}
		for sid, t := range f.busy {
			out[sid] = map[string]any{"type": t}
		}
		f.mu.Unlock()
		writeJSON(w, out)
	})
	mux.HandleFunc("/session/", f.handleSession)
	mux.HandleFunc("/event", f.handleEvent)
	mux.HandleFunc("/provider", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{
			"all": []map[string]any{{
				"id": "fake", "name": "Fake LLM", "source": "config", "env": []string{}, "options": map[string]any{},
				"models": map[string]any{
					"dummy": map[string]any{"id": "dummy", "name": "Dummy Model", "status": "active",
						"capabilities": map[string]any{"reasoning": false, "attachment": false},
						"cost":         map[string]any{"input": 0, "output": 0},
						"limit":        map[string]any{"context": 128000}},
					"dummy-think": map[string]any{"id": "dummy-think", "name": "Dummy Thinking", "status": "beta",
						"capabilities": map[string]any{"reasoning": true, "attachment": true},
						"cost":         map[string]any{"input": 3, "output": 15},
						"limit":        map[string]any{"context": 200000},
						"variants":     map[string]any{"low": map[string]any{}, "high": map[string]any{}}},
				},
			}},
			"default":   map[string]any{"fake": "dummy"},
			"connected": []string{"fake"},
		})
	})
	mux.HandleFunc("/agent", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []map[string]any{
			{"name": "build", "mode": "primary", "description": "Default coding agent"},
			// `plan` carries a configured model+variant: selecting it should switch
			// the composer's model to match.
			{"name": "plan", "mode": "primary", "description": "Read-only planning agent",
				"model": map[string]any{"providerID": "fake", "modelID": "dummy-think"}, "variant": "high"},
			{"name": "general", "mode": "subagent", "description": "General subagent"},
			// hidden + subagent must never reach the composer picker.
			{"name": "summarize", "mode": "primary", "hidden": true, "description": "Internal"},
		})
	})
	// Slash-command catalog (composer autocomplete).
	mux.HandleFunc("/command", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []map[string]any{
			{"name": "init", "description": "guided AGENTS.md setup", "source": "command"},
			{"name": "compact", "description": "summarize the conversation", "source": "command"},
		})
	})
	// File finder (composer @file autocomplete) — fuzzy path match.
	mux.HandleFunc("/find/file", func(w http.ResponseWriter, r *http.Request) {
		q := strings.ToLower(r.URL.Query().Get("query"))
		all := []string{"src/parser.go", "src/parser_test.go", "README.md", "cmd/main.go"}
		out := []string{}
		for _, p := range all {
			if q == "" || strings.Contains(strings.ToLower(p), q) {
				out = append(out, p)
			}
		}
		writeJSON(w, out)
	})
	mux.HandleFunc("/project", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []map[string]any{
			{"id": "p1", "worktree": "/work/alpha", "name": "alpha", "time": map[string]any{"created": 1, "updated": 200}},
			{"id": "p2", "worktree": "/work/beta", "name": "beta", "time": map[string]any{"created": 1, "updated": 100}},
			// Same worktree as p1 under a different id (OpenCode does this on re-init);
			// the recents list must dedupe by directory so alpha shows once.
			{"id": "p1b", "worktree": "/work/alpha", "name": "alpha", "time": map[string]any{"created": 1, "updated": 50}},
		})
	})
	// On-demand session-name generation (the "Regenerate name" action). Mirrors
	// OpenCode's POST /experimental/project/:projectID/copy/generate-name, which
	// runs the small model and returns a short slug from the supplied context.
	mux.HandleFunc("/experimental/project/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/copy/generate-name") {
			body := map[string]any{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			writeJSON(w, map[string]any{"name": "fixture-generated-name"})
			return
		}
		http.NotFound(w, r)
	})
	mux.HandleFunc("/lsp", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []map[string]any{{"id": "gopls", "state": "running", "extensions": []string{".go"}}})
	})
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{
			"context7": map[string]any{"status": "connected", "type": "remote"},
			"local-fs": map[string]any{"status": "connected", "type": "local"},
		})
	})
	mux.HandleFunc("/config", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{
			"plugin":        []string{"opencode-notify", "github:acme/opencode-plugin-very-long-name@v1.2.3"},
			"mcp":           map[string]any{"context7": map[string]any{"type": "remote"}},
			"lsp":           map[string]any{"go": map[string]any{"command": []string{"gopls"}}},
			"default_agent": "plan",
		})
	})
	mux.HandleFunc("/file/content", func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Query().Get("path")
		writeJSON(w, map[string]any{
			"type":    "text",
			"content": "// " + p + " (fixture)\npackage demo\n\nfunc Parse(s string) (*AST, error) {\n\treturn parse(s)\n}\n",
		})
	})
	mux.HandleFunc("/vcs", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"branch": "main", "default_branch": "main"})
	})
	mux.HandleFunc("/vcs/diff", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []map[string]any{
			{"file": "parser.go", "status": "modified", "additions": 2, "deletions": 1,
				"patch": "@@ -1,3 +1,4 @@\n func Parse(s string) (*AST, error) {\n-\treturn parse(s)\n+\ttok := tokenize(s)\n+\treturn parse(tok)\n }"},
		})
	})
	// /instance/dispose (slice 5, additive): reload-project's upstream
	// eviction call. A 204 lets the reload proceed to its aggregator
	// teardown — required to exercise the drain-loop teardown path in the
	// e2e cluster (real opencode accepts dispose; the fake previously 404'd,
	// surfacing as a reload 502 before teardown).
	mux.HandleFunc("/instance/dispose", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("/fixture/reset", f.handleFixtureReset)
	mux.HandleFunc("/fixture/busy", f.handleFixtureBusy)
	mux.HandleFunc("/fixture/slow-tail", f.handleFixtureSlowTail)
	mux.HandleFunc("/fixture/idle", f.handleFixtureIdle)
	mux.HandleFunc("/fixture/error", f.handleFixtureError)
	mux.HandleFunc("/fixture/compaction-burst", f.handleFixtureCompactionBurst)
	mux.HandleFunc("/fixture/orphan", f.handleFixtureOrphan)
	mux.HandleFunc("/fixture/delete", f.handleFixtureDelete)
	mux.HandleFunc("/fixture/seed-project", f.handleFixtureSeedProject)
	mux.HandleFunc("/fixture/agent-hold/arm", f.handleFixtureAgentHoldArm)
	mux.HandleFunc("/fixture/agent-hold/release", f.handleFixtureAgentHoldRelease)
	mux.HandleFunc("/fixture/agent-hold/reset", f.handleFixtureAgentHoldReset)
	// Reply-hold latch (send-net-resilience slice 4a): park the next
	// permission/question reply POST so the SPA's reply-resilience surfaces
	// (outcome-unknown + Retry, gone terminal, event convergence) can be
	// exercised against the real daemon verb + event stack.
	mux.HandleFunc("/fixture/reply-hold/arm", f.handleFixtureReplyHoldArm)
	mux.HandleFunc("/fixture/reply-hold/release", f.handleFixtureReplyHoldRelease)
	mux.HandleFunc("/fixture/reply-hold/reset", f.handleFixtureReplyHoldReset)
	mux.HandleFunc("/fixture/new-session-hold/arm", f.handleFixtureNewHoldArm)
	mux.HandleFunc("/fixture/new-session-hold/release", f.handleFixtureNewHoldRelease)
	mux.HandleFunc("/fixture/create-hold/arm", f.handleFixtureCreateHoldArm)
	mux.HandleFunc("/fixture/create-hold/release", f.handleFixtureCreateHoldRelease)
	mux.HandleFunc("/fixture/create-hold/reset", f.handleFixtureCreateHoldReset)
	// Prompt-hold latch + delivery witness (queue-delivery-custody e2e):
	// park the next normal prompt_async turn BEFORE persistence/events;
	// /state is the raw witness (arrivals + persisted user IDs, duplicates
	// preserved). Accessed through the daemon's /oc proxy by the e2e's
	// request client. TEST-ONLY; never reached by the shipped binary.
	mux.HandleFunc("/fixture/prompt-hold/arm", f.handleFixturePromptHoldArm)
	mux.HandleFunc("/fixture/prompt-hold/release", f.handleFixturePromptHoldRelease)
	mux.HandleFunc("/fixture/prompt-hold/reset", f.handleFixturePromptHoldReset)
	mux.HandleFunc("/fixture/prompt-hold/state", f.handleFixturePromptHoldState)
	mux.HandleFunc("/fixture/mp-seed", f.handleMPSeed)
	mux.HandleFunc("/fixture/mp-workload/start", f.handleMPWorkloadStart)
	mux.HandleFunc("/fixture/mp-workload/release", f.handleMPWorkloadRelease)
	mux.HandleFunc("/fixture/mp-workload/status", f.handleMPWorkloadStatus)
	mux.HandleFunc("/fixture/mp-workload/stop", f.handleMPWorkloadStop)
	mux.HandleFunc("/fixture/mp-workload/reset", f.handleMPWorkloadReset)
	mux.HandleFunc("/question/", f.handleQuestion)
	mux.HandleFunc("/question", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		out := make([]map[string]any, 0, len(f.pendingQReq))
		for _, req := range f.pendingQReq {
			out = append(out, req)
		}
		writeJSON(w, out)
	})
	mux.HandleFunc("/permission", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		out := make([]map[string]any, 0, len(f.pendingP))
		for _, req := range f.pendingP {
			out = append(out, req)
		}
		writeJSON(w, out)
	})
	// Canonical reply route: POST /permission/:requestID/reply {reply}.
	mux.HandleFunc("/permission/", func(w http.ResponseWriter, r *http.Request) {
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/") // ["permission", id, "reply"]
		if len(parts) < 3 || parts[2] != "reply" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		id := parts[1]
		f.mu.Lock()
		_, pending := f.pendingP[id]
		f.mu.Unlock()
		if !pending {
			// Upstream parity (sst/opencode v1.17.18): the pending map is
			// in-memory and SINGLE-SHOT — a reply for a request that is no
			// longer pending 404s (the daemon maps it → 410 for the SPA via
			// goneOn404, which drives the reply gone-terminal e2e). The old
			// always-200 shape never existed on a real server.
			http.Error(w, `{"error":"permission request not pending"}`, http.StatusNotFound)
			return
		}
		apply := func() { f.applyPermissionReply(id) }
		if f.parkReplyHold(w, r, "permission", id, apply) {
			return // parked: the release posture decides its fate
		}
		apply()
		writeJSON(w, true)
	})
	return mux
}

// applyPermissionReply resolves a pending permission request: clears it and
// emits permission.replied (the daemon→FE permission.delete convergence
// channel). Shared by the live reply routes (canonical + legacy) and the
// reply-hold release-apply posture (slice 4a).
func (f *FakeOpenCode) applyPermissionReply(id string) {
	f.mu.Lock()
	req := f.pendingP[id]
	delete(f.pendingP, id)
	f.mu.Unlock()
	sid := ""
	if req != nil {
		sid, _ = req["sessionID"].(string)
	}
	f.emit("permission.replied", map[string]any{"sessionID": sid, "requestID": id})
}

// handleQuestion answers a pending question: POST /question/:id/reply.
func (f *FakeOpenCode) handleQuestion(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/") // ["question", id, "reply"]
	if len(parts) < 3 || parts[2] != "reply" || r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	id := parts[1]
	var body struct {
		Answers [][]string `json:"answers"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	_, pending := f.pendingQ[id]
	f.mu.Unlock()
	if !pending {
		// Upstream parity (sst/opencode v1.17.18): the question pending map is
		// in-memory and SINGLE-SHOT — a reply for a request that is no longer
		// pending 404s (the daemon maps it → 410 for the SPA via goneOn404,
		// driving the reply gone-terminal e2e). The old always-200 shape never
		// existed on a real server.
		http.Error(w, `{"error":"question request not pending"}`, http.StatusNotFound)
		return
	}
	apply := func() { f.applyQuestionReply(id, body.Answers) }
	if f.parkReplyHold(w, r, "question", id, apply) {
		return // parked: the release posture decides its fate
	}
	apply()
	writeJSON(w, map[string]any{"ok": true})
}

// applyQuestionReply resolves a pending question: clears it, emits
// question.replied (the daemon→FE question.delete convergence channel), and
// continues the turn with a streamed assistant reply. Shared by the live reply
// route and the reply-hold release-apply posture (slice 4a).
func (f *FakeOpenCode) applyQuestionReply(id string, answers [][]string) {
	f.mu.Lock()
	sid := f.pendingQ[id]
	delete(f.pendingQ, id)
	delete(f.pendingQReq, id)
	f.mu.Unlock()
	if sid == "" {
		return
	}
	f.emit("question.replied", map[string]any{
		"sessionID": sid, "requestID": id, "answers": answers,
	})
	// Continue the turn: the assistant acts on the answer and streams a reply,
	// so the user sees a visible result after replying.
	chosen := "your choice"
	if len(answers) > 0 && len(answers[0]) > 0 {
		chosen = answers[0][0]
	}
	f.mu.Lock()
	f.counter++
	n := f.counter
	f.mu.Unlock()
	go f.streamAssistant(sid, fmt.Sprintf("aq%d", n), fmt.Sprintf("apq%d", n),
		[]string{"Got it — going with **" + chosen + "**.", "\n\nProceeding now."})
}

// parkReplyHold implements the reply-hold latch's PARK side: if the latch is
// armed for `kind`, this call consumes it, records the reply's {id, apply}
// payload, and BLOCKS until /fixture/reply-hold/release sets a posture (or the
// parked request's context dies — the real-world shape when the SPA's 10s
// bound aborts the fetch and the daemon cancels its upstream call). Returns
// true when the request was parked (the caller must NOT answer it — the
// posture, executed here, answers instead).
//
// Postures (see handleFixtureReplyHoldRelease):
//
//	apply → apply the parked reply (emit + clear pending) and 200 it;
//	drop  → clear pending SILENTLY (no event — the shutdown/timeout world)
//	        and 404 it (the daemon maps that to the SPA's 410 gone terminal);
//	pass/"" → do NOT apply: pending stays intact. Used with an already-dead
//	        parked request so a RETRY re-executes normally (retry-then-success).
func (f *FakeOpenCode) parkReplyHold(w http.ResponseWriter, r *http.Request, kind, id string, apply func()) bool {
	f.replyHoldMu.Lock()
	if !f.replyHoldArmed || f.replyHoldKind != kind {
		f.replyHoldMu.Unlock()
		return false
	}
	// Consume the one-shot latch and park.
	f.replyHoldArmed = false
	f.replyHoldParked = true
	f.replyHoldID = id
	f.replyHoldApply = apply
	f.replyHoldMode = ""
	if f.replyHoldWake == nil {
		// Defensive (G2 close discipline): never park on a nil wake — a
		// stale nil left by a prior release/reset would block this park
		// until its context dies.
		f.replyHoldWake = make(chan struct{})
	}
	wake := f.replyHoldWake
	f.replyHoldMu.Unlock()

	select {
	case <-wake:
	case <-r.Context().Done():
		// The client (the daemon, whose ctx the SPA's 10s abort cancelled)
		// went away. Exit WITHOUT applying and WITHOUT answering: pending
		// stays intact; the parked payload is kept so a later release with
		// apply/drop can still posture the world posthumously.
		f.replyHoldMu.Lock()
		f.replyHoldParked = false
		f.replyHoldMu.Unlock()
		return true
	}

	f.replyHoldMu.Lock()
	f.replyHoldParked = false
	mode := f.replyHoldMode
	f.replyHoldMu.Unlock()
	if f.applyReplyHoldPosture(mode, kind, id, apply) {
		writeJSON(w, true)
	} else if mode == "drop" {
		http.Error(w, `{"error":"reply dropped (fixture)"}`, http.StatusNotFound)
	} else {
		// "pass" / "": pending intact; the parked POST is not processed. A
		// still-connected client gets an honest 503 (the daemon surfaces that
		// as an outcome-unknown 502); the real e2e path is the dead client.
		http.Error(w, `{"error":"reply parked (pass posture)"}`, http.StatusServiceUnavailable)
	}
	return true
}

// applyReplyHoldPosture runs a release posture's SIDE EFFECTS ONLY (no HTTP
// answer): apply → run the captured apply (emit + clear pending); drop →
// clear pending silently (no event — the upstream shutdown/timeout world);
// pass → nothing (pending stays intact). Returns true when the reply was
// APPLIED (the caller answers 200), false otherwise. Shared by the live
// parked handler (after wake) and the posthumous release path (parked request
// already died; only its captured {id, apply} payload remains).
func (f *FakeOpenCode) applyReplyHoldPosture(mode, kind, id string, apply func()) bool {
	switch mode {
	case "apply":
		apply()
		return true
	case "drop":
		f.mu.Lock()
		if kind == "question" {
			delete(f.pendingQ, id)
			delete(f.pendingQReq, id)
		} else {
			delete(f.pendingP, id)
		}
		f.mu.Unlock()
		return false
	default: // "pass" / ""
		return false
	}
}

// handleFixtureReplyHoldArm arms the one-shot reply-hold latch: the NEXT
// pending-valid permission ("permission") or question ("question") reply POST
// parks instead of applying.
func (f *FakeOpenCode) handleFixtureReplyHoldArm(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Kind string `json:"kind"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if body.Kind != "permission" && body.Kind != "question" {
		http.Error(w, `{"error":"kind must be \"permission\" or \"question\""}`, http.StatusBadRequest)
		return
	}
	f.replyHoldMu.Lock()
	f.replyHoldArmed = true
	f.replyHoldKind = body.Kind
	f.replyHoldParked = false
	f.replyHoldID = ""
	f.replyHoldApply = nil
	f.replyHoldMode = ""
	f.replyHoldWake = make(chan struct{})
	f.replyHoldMu.Unlock()
	writeJSON(w, map[string]any{"ok": true})
}

// handleFixtureReplyHoldRelease chooses the parked reply's fate.
//
//	mode=pass  → leave pending intact (retry re-executes normally);
//	mode=apply → apply the parked reply now (emit + clear — the "it landed
//	             after all" event-convergence shape);
//	mode=drop  → clear pending silently, emit nothing (the shutdown world).
//
// When the parked request already died (the SPA's 10s abort), apply/drop still
// posture the world POSTHUMOUSLY via the captured payload — the response is
// reported as {"ok":true,"posthumous":true}.
func (f *FakeOpenCode) handleFixtureReplyHoldRelease(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Mode string `json:"mode"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if body.Mode != "pass" && body.Mode != "apply" && body.Mode != "drop" {
		http.Error(w, `{"error":"mode must be \"pass\", \"apply\" or \"drop\""}`, http.StatusBadRequest)
		return
	}
	f.replyHoldMu.Lock()
	parked := f.replyHoldParked
	id := f.replyHoldID
	apply := f.replyHoldApply
	kind := f.replyHoldKind
	if parked {
		// Live parked handler: hand it the posture and wake it. The wake
		// channel is NIL'D under this same mutex when closed (G2 close
		// discipline): replyHoldParked stays true until the woken handler
		// re-locks, and a second release — or a reset — arriving in that
		// window would otherwise close an already-closed channel and panic
		// the process.
		if f.replyHoldWake != nil {
			f.replyHoldMode = body.Mode
			close(f.replyHoldWake)
			f.replyHoldWake = nil
			f.replyHoldMu.Unlock()
			writeJSON(w, map[string]any{"ok": true})
			return
		}
		// Already released: the parked handler is waking with the first
		// posture. Overwriting the mode now would race its read; answer ok
		// (the posture is already dispatched) without touching the latch.
		f.replyHoldMu.Unlock()
		writeJSON(w, map[string]any{"ok": true, "alreadyReleased": true})
		return
	}
	if id == "" || apply == nil {
		// No park ever happened (or was reset): nothing to posture.
		f.replyHoldMode = body.Mode
		f.replyHoldMu.Unlock()
		writeJSON(w, map[string]any{"ok": true, "noPark": true})
		return
	}
	// Posthumous: the parked request died on ctx cancellation; its captured
	// payload is the only remnant. Execute the posture's SIDE EFFECTS here
	// (pass is a no-op — pending was left intact by the dead park); the
	// release endpoint's own response reports the posthumous execution.
	f.replyHoldMode = body.Mode
	f.replyHoldID = ""
	f.replyHoldApply = nil
	f.replyHoldMu.Unlock()
	if body.Mode != "pass" {
		f.applyReplyHoldPosture(body.Mode, kind, id, apply)
	}
	writeJSON(w, map[string]any{"ok": true, "posthumous": true})
}

// handleFixtureReplyHoldReset clears the latch entirely (test hygiene). A
// still-parked handler is woken with the "" posture (pass — no apply).
func (f *FakeOpenCode) handleFixtureReplyHoldReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	f.replyHoldMu.Lock()
	parked := f.replyHoldParked
	f.replyHoldArmed = false
	f.replyHoldKind = ""
	f.replyHoldParked = false
	f.replyHoldID = ""
	f.replyHoldApply = nil
	f.replyHoldMode = ""
	if parked && f.replyHoldWake != nil {
		// Same nil-guard as release (G2): parked may still read true in the
		// window before the woken handler re-locks — never close an
		// already-closed (nil'd) wake.
		close(f.replyHoldWake)
		f.replyHoldWake = nil
	}
	f.replyHoldMu.Unlock()
	writeJSON(w, map[string]any{"ok": true})
}

func (f *FakeOpenCode) handleSessionRoot(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		// Create a new session (powers the sidebar "New session" button AND
		// the create-certainty /vh/session/create route).
		f.mu.Lock()
		f.counter++
		f.createArrivals++ // test-only observability (see createArrivals doc)
		now := float64(time.Now().UnixMilli())
		s := map[string]any{
			"id": fmt.Sprintf("ses_new%d", f.counter), "projectID": "proj", "title": "New session",
			"directory": demoDir, "time": map[string]any{"created": now, "updated": now},
		}
		f.sessions = append(f.sessions, s)
		// Create-hold mode (create-certainty Slice 1): commit FIRST (row +
		// emit below — the faithful path), then shape the RESPONSE per the
		// armed mode. ONE-SHOT: this create consumes the mode, so a leaked arm
		// cannot hold a later create. The generation fences reset-during-hold
		// (see createGen doc).
		mode := CreateNormal
		gen := uint64(0)
		if f.createMode != CreateNormal {
			mode = f.createMode
			f.createMode = CreateNormal // one-shot consumption
			gen = f.createGen
			f.createHeldIDs = append(f.createHeldIDs, s["id"].(string))
		}
		f.mu.Unlock()
		f.emit("session.created", map[string]any{"info": s})
		switch mode {
		case CreateCommitThenDropResponse:
			// Permanently-lost-id boundary: upstream committed (row + emit
			// above) but the caller NEVER receives the id.
			f.dropResponse(w)
			return
		case CreateCommitThenHoldResponse:
			// Delayed-response boundary: upstream committed; withhold the
			// response until released (or invalidated by reset / caller gone).
			// Blocks OUTSIDE f.mu (newHoldBlock discipline).
			f.createHoldMu.Lock()
			block := f.createHoldBlock
			f.createHoldMu.Unlock()
			if block != nil {
				select {
				case <-block:
				case <-r.Context().Done():
					return // caller went away mid-hold; nothing to deliver
				}
			}
			// block == nil here means release/reset already ran BEFORE this
			// handler parked — fall through to the SAME generation check: a
			// plain release (gen unchanged) still delivers; a reset (gen
			// bumped, session deleted) invalidates.
			f.mu.Lock()
			invalidated := f.createGen != gen
			f.mu.Unlock()
			if invalidated {
				// A reset bumped the generation (and deleted this session):
				// the late id must NOT be delivered. An explicit error (not a
				// silent drop) keeps the worker's unknown classification
				// debuggable.
				http.Error(w, "fixture: create hold invalidated by reset", http.StatusBadGateway)
				return
			}
			writeJSON(w, s)
			return
		}
		writeJSON(w, s)
		return
	}
	// Multi-project: scope by the x-opencode-directory header. All real fixture
	// sessions live under the consolidated demoDir, so a request for that dir
	// falls through to the full real set below (reproducing the everything-visible
	// behavior the e2e suite relies on, now via an explicit project dir instead
	// of the synthetic default-project/cwd). Any OTHER non-empty directory:
	//   - if SeedMultiProject populated REAL sessions under that dir, serve THEM
	//     (the Phase-A1 multi-project substrate — distinct dirs with genuinely
	//     distinct session/message data, not placeholders);
	//   - else return the synthetic per-directory placeholder so the project
	//     switcher remains demoable/testable for dirs with no real sessions
	//     (e.g. /work/alpha).
	if dir := r.Header.Get("x-opencode-directory"); dir != "" && dir != demoDir {
		f.mu.Lock()
		wantArchived := r.URL.Query().Get("archived") == "true"
		scoped := make([]map[string]any, 0, 4)
		for _, s := range f.sessions {
			if d, _ := s["directory"].(string); d == dir {
				if id, _ := s["id"].(string); f.archived[id] == wantArchived {
					scoped = append(scoped, f.withArchivedTime(s))
				}
			}
		}
		f.mu.Unlock()
		if len(scoped) > 0 {
			writeJSON(w, scoped)
			return
		}
		base := dir
		if i := strings.LastIndex(strings.TrimRight(dir, "/"), "/"); i >= 0 {
			base = strings.TrimRight(dir, "/")[i+1:]
		}
		now := float64(time.Now().UnixMilli())
		writeJSON(w, []map[string]any{
			{"id": "proj_" + base, "title": "Project: " + base, "directory": dir,
				"time": map[string]any{"created": now - 1000, "updated": now}},
		})
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	wantArchived := r.URL.Query().Get("archived") == "true"
	out := make([]map[string]any, 0, len(f.sessions))
	for _, s := range f.sessions {
		// The consolidated listing serves only the consolidated demoDir set:
		// SeedMultiProject sessions belong to their OWN directory scope (served
		// by the branch above) and must never leak into the demoDir/default
		// listing. All New()-seeded sessions carry directory == demoDir, so
		// this filter is a no-op unless multi-project seeding happened.
		if d, _ := s["directory"].(string); d != "" && d != demoDir {
			continue
		}
		id, _ := s["id"].(string)
		if f.archived[id] == wantArchived {
			out = append(out, f.withArchivedTime(s))
		}
	}
	writeJSON(w, out)
}

// withArchivedTime returns a copy of the session with time.archived set when the
// session is archived (mirrors OpenCode's native archive field).
func (f *FakeOpenCode) withArchivedTime(s map[string]any) map[string]any {
	id, _ := s["id"].(string)
	if !f.archived[id] {
		return s
	}
	cp := map[string]any{}
	for k, v := range s {
		cp[k] = v
	}
	t := map[string]any{}
	if orig, ok := s["time"].(map[string]any); ok {
		for k, v := range orig {
			t[k] = v
		}
	}
	t["archived"] = float64(time.Now().UnixMilli())
	cp["time"] = t
	return cp
}

func (f *FakeOpenCode) handleSession(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/") // ["session", id, action?, ...]
	id := ""
	action := ""
	if len(parts) >= 2 {
		id = parts[1]
	}
	if len(parts) >= 3 {
		action = parts[2]
	}

	switch {
	case action == "" && r.Method == http.MethodPatch:
		// Update a session: archive (time.archived) and/or title.
		//
		// FAITHFUL to OpenCode 1.17.x UpdatePayload
		// (Schema.optional(Schema.Finite)): a PRESENT JSON null for
		// time.archived is REJECTED with 400 — the schema does not accept
		// null. Only a finite number value is accepted, and it always SETS
		// archived (PATCH can never CLEAR it). This is exactly why vh-solara
		// unarchives via a direct SQLite write instead of PATCH; see
		// docs/architecture/opencode-sqlite-unarchive.md. The previous fixture
		// modeled null-as-clear, which hid the real 400 for months.
		//
		// `archived` is decoded as json.RawMessage so a present null can be
		// told apart from an absent key (both would otherwise be a nil
		// *float64).
		var body struct {
			Title *string `json:"title"`
			Time  *struct {
				Archived json.RawMessage `json:"archived"`
			} `json:"time"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Time != nil && len(body.Time.Archived) > 0 {
			// time.archived key is PRESENT.
			if strings.TrimSpace(string(body.Time.Archived)) == "null" {
				http.Error(w, "time.archived must be a finite timestamp; null is not accepted (OpenCode 1.17.x rejects clearing via PATCH)", http.StatusBadRequest)
				return
			}
			var ts float64
			if err := json.Unmarshal(body.Time.Archived, &ts); err != nil {
				http.Error(w, "time.archived must be a number", http.StatusBadRequest)
				return
			}
			f.mu.Lock()
			f.archived[id] = true // a finite value always SETS archived; PATCH never clears.
			f.mu.Unlock()
		}
		var updated map[string]any
		if body.Title != nil {
			f.mu.Lock()
			for _, s := range f.sessions {
				if s["id"] == id {
					s["title"] = *body.Title
					updated = s
					break
				}
			}
			f.mu.Unlock()
		}
		if updated != nil {
			f.emit("session.updated", map[string]any{"info": updated})
		}
		writeJSON(w, map[string]any{"id": id})
		return
	case action == "permissions" && r.Method == http.MethodPost:
		permID := parts[len(parts)-1]
		f.mu.Lock()
		_, pending := f.pendingP[permID]
		f.mu.Unlock()
		if !pending {
			// Upstream parity (sst/opencode v1.17.18): the session-scoped
			// legacy permission reply also 404s when the request is no longer
			// pending. Without this, the daemon's canonical→legacy fallback
			// (pkg/opencode/client.go ReplyPermission) would see a bogus 200
			// here after the canonical route 404'd, and the SPA could never
			// observe the honest 410 gone terminal.
			http.Error(w, `{"error":"permission request not pending"}`, http.StatusNotFound)
			return
		}
		f.applyPermissionReply(permID)
		writeJSON(w, map[string]any{"ok": true})
		return
	case action == "shell" && r.Method == http.MethodPost:
		body := map[string]any{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		cmd, _ := body["command"].(string)
		go f.simulateShell(id, cmd)
		writeJSON(w, map[string]any{"ok": true})
		return
	case action == "fork" && r.Method == http.MethodPost:
		f.mu.Lock()
		f.counter++
		now := float64(time.Now().UnixMilli())
		s := map[string]any{"id": fmt.Sprintf("ses_fork%d", f.counter), "parentID": id,
			"title": "Fork", "directory": demoDir, "time": map[string]any{"created": now, "updated": now}}
		f.sessions = append(f.sessions, s)
		f.mu.Unlock()
		f.emit("session.created", map[string]any{"info": s})
		writeJSON(w, s)
		return
	case (action == "revert" || action == "unrevert") && r.Method == http.MethodPost:
		writeJSON(w, map[string]any{"ok": true}) // fixture: acknowledge
		return
	case action == "abort" && r.Method == http.MethodPost:
		// Like real OpenCode, abort does NOT emit an idle event — the client must
		// clear its own working state optimistically.
		writeJSON(w, map[string]any{"ok": true})
		return
	case action == "message" && r.Method == http.MethodGet && len(parts) >= 4:
		// Exact-GET: GET /session/:sid/message/:mid — the authoritative
		// single-message lookup the queue reconciler (Slice 6) uses to decide
		// whether a dispatched item became a real persisted user message under
		// the queue's minted correlation id. Mirrors real OpenCode:
		//   - non-msg_-prefixed id → 400 (caller bug; same as real server)
		//   - composite (sid, mid) matches a persisted USER message → 200
		//     {"info":{...},"parts":[...]}
		//   - no match (wrong session / wrong id / assistant message) → 404
		// The composite key is enforced by f.messages being keyed by sessionID
		// (a mid is unique within its session; a foreign session's store is a
		// different slice), so session isolation is structural. The reconciler
		// additionally requires info.role==="user" && info.id===minted, so an
		// assistant message with a colliding id (never happens — ids are
		// globally unique) still fails the caller's exact-match check.
		//
		// Test-only exact-GET seam (off by default): count every lookup, then —
		// only when ArmReconcileGetBlock has installed a sentinel — block until
		// ReleaseReconcileGetBlock closes it. Used by the reconcile in-flight-guard
		// e2e test (tests/e2e) to hold the first reconcile pass's GET mid-flight.
		atomic.AddInt64(&f.reconcileGetCount, 1)
		f.reconcileGetHookMu.Lock()
		block := f.reconcileGetBlock
		f.reconcileGetHookMu.Unlock()
		if block != nil {
			<-block
		}
		mid := parts[3]
		if !strings.HasPrefix(mid, "msg_") {
			http.Error(w, "fixture: message id must be msg_-prefixed", http.StatusBadRequest)
			return
		}
		f.mu.Lock()
		var found *messageWithParts
		for i := range f.messages[id] {
			m := &f.messages[id][i]
			if role, _ := m.Info["role"].(string); role == "user" {
				if mid2, _ := m.Info["id"].(string); mid2 == mid {
					found = m
					break
				}
			}
		}
		f.mu.Unlock()
		if found == nil {
			http.Error(w, "fixture: message not found", http.StatusNotFound)
			return
		}
		writeJSON(w, map[string]any{"info": found.Info, "parts": found.Parts})
		return
	case action == "message" && r.Method == http.MethodPost:
		body := map[string]any{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		go f.simulatePrompt(id, promptText(body), promptMessageID(body))
		writeJSON(w, map[string]any{"ok": true})
		return
	case action == "prompt_async" && r.Method == http.MethodPost:
		// Mirror real OpenCode: persist the user message and return 204
		// immediately; the reply arrives over the event stream. The response
		// MODE is test-controllable (SetPromptAsyncMode) so the e2e
		// queue-recovery test can model the ambiguous-receipt window
		// (commit-then-drop) that FIX-QUEUE-STUCK-1's recovery targets.
		body := map[string]any{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		text := promptText(body)
		// messageID is vh-solara's queue correlation id (Slice 5), threaded in
		// by the dispatch path. Real OpenCode persists the user message with
		// this EXACT id (caller-id-wins); the fake honors it identically so a
		// later GET /session/:sid/message/:mid can reconcile the item.
		messageID := promptMessageID(body)
		f.mu.Lock()
		f.promptArrivals[id]++ // test-only observability (see promptArrivals doc)
		if f.promptArrivalIDs == nil {
			f.promptArrivalIDs = map[string][]string{}
		}
		f.promptArrivalIDs[id] = append(f.promptArrivalIDs[id], messageID) // test-only (see promptArrivalIDs doc)
		mode := f.promptAsyncMode
		// Slice-2a DelayedPersist capture: the delay and restart generation are
		// read in the SAME critical section as the mode so the deferred commit's
		// behavior is fixed atomically at arrival time. The reset generation is
		// captured alongside it (defer-delayedpersist-resetgen-fence): a
		// /fixture/reset between arrival and the deferred commit bumps resetGen,
		// and the restored baseline must not absorb the stale write — the same
		// invalidation shape the resetGen counter already gives leaked stall
		// defers (see the resetGen field doc).
		delay := f.promptPersistDelay
		arrivalRestartGen := f.restartGen
		arrivalResetGen := f.resetGen[id]
		f.mu.Unlock()
		switch mode {
		case PromptAsyncCommitThenDropResponse:
			// Commit the user message FIRST (real OpenCode persists before
			// responding), THEN drop the response. The queue item is now stuck
			// in `dispatching`: OpenCode recorded the turn but the caller never
			// got the 204, so it can never resolve to sent/failed. No assistant
			// turn is started — the dispatch is considered lost.
			f.commitUserMessage(id, text, messageID)
			f.dropResponse(w)
			return
		case PromptAsyncRejectBeforeCommit:
			// Clean rejection: NO user message persisted (OpenCode never
			// received the prompt). Not exercised by the recovery slice.
			http.Error(w, "fixture: rejected before commit", http.StatusBadGateway)
			return
		case PromptAsyncDelayedPersist:
			// Faithful-to-real-async-persist path: answer 204 NOW, commit the
			// user message LATER (after the captured delay). A SimulateRestart
			// before the delay elapses discards the pending commit (the
			// restart generation check) — the post-restart-404 topology. A
			// /fixture/reset before the delay elapses discards it too (the
			// resetGen check): the reset restored the baseline and emitted
			// message.removed for what it cleared, so a late landing commit
			// would re-pollute the restored transcript with NO accompanying
			// removal event — exactly the cross-test accumulation the reset
			// exists to prevent. Both generations are re-checked and the
			// commit performed in ONE continuous f.mu hold
			// (commitUserMessageIfGensMatch) so no reset can interleave
			// between the check and the append. The commit itself goes through
			// the same core as commitUserMessage, so the caller-id-wins
			// correlation id contract is identical to every other mode.
			go func() {
				time.Sleep(delay)
				f.commitUserMessageIfGensMatch(id, text, messageID, arrivalRestartGen, arrivalResetGen)
			}()
			w.WriteHeader(http.StatusNoContent)
			return
		default:
			// PromptAsyncNormal: the faithful path. The queue-delivery-custody
			// latch (promptHoldGate) parks the turn BEFORE simulatePrompt —
			// outside f.mu, in the detached goroutine — so while held NEITHER
			// the user-message persistence NOR any event emission (busy, user
			// message.updated/part, assistant stream) has happened. Unarmed (the
			// permanent default for every existing fixture/test) the gate is a
			// no-op (one uncontended mutex acquire) and this path is
			// behaviorally identical to the previous
			// `go f.simulatePrompt(...)`.
			go func() {
				if f.promptHoldGate(id) {
					f.simulatePrompt(id, text, messageID)
				}
			}()
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}

	// Slow-hydration fixture mode (e2e reveal-gate coverage): hold the "slow"
	// session's full-message GET for a bounded window so the Slice-C async-hydration
	// partial→loaded state is observable by Playwright. The production fixture
	// returns messages instantly, so without this the partial-hydration window —
	// and thus the .chat-content opacity:0 reveal gate (web/src/styles.css,
	// ChatView.tsx `revealed()`) — can't be exercised end-to-end. The aggregator
	// streams a partial snapshot (messagesLoaded=false) while this GET is in flight,
	// then message.* deltas + messages.loaded once it returns (see
	// pkg/web/integration_test.go::TestStreamAsyncHydration for the exact shape).
	//
	// Sleep OUTSIDE f.mu — mirrors pkg/web/integration_test.go's msgHold pattern —
	// so the held fetch can't block the /session list endpoint, the /event SSE
	// stream's emit(), or the cold-seed fan-out for other sessions during the
	// serial e2e suite. Bounded well under 1.5s so a hung/leaked run can't wedge
	// the serial suite while still reliably exposing both the hidden + revealed
	// states. (Cold-seed's MessagesTail GET also hits this and sleeps once in the
	// background; harmless — it only postpones slow's lastAgent chip, not session
	// availability, and does NOT mark MessagesLoaded so the client-open fetch
	// still fires and produces the partial window.)
	//
	// Keyed off the session ID (NOT prompt text like [[stall]]/[[perm]]/[[ask]] in
	// simulatePrompt) because the partial snapshot is produced by the aggregator
	// stream on session open, not by a prompt — there is no prompt text to match.
	if id == "slow" && r.Method == http.MethodGet {
		time.Sleep(900 * time.Millisecond)
	}

	// Agent-evidence hold (web/tests/e2e/agent-hydration-send.spec.ts): while
	// armed, the agenthold session's message-LIST GET is held INDEFINITELY
	// (until /fixture/agent-hold/release), not for a bounded sleep — the
	// composer's "Resolving agent…" pending window must be observable for as
	// long as the spec needs, with release as the ONLY clock (no timing-only
	// sleeps in the acceptance contract). Like the slow-sleep above, the block
	// happens OUTSIDE f.mu: a held GET holds no locks, so the /session list,
	// the SSE emit fan-out, and sibling cold-seed fetches keep flowing. Only
	// the message-LIST GET reaches here — the exact-GET (/message/:mid) and
	// every mutating action return inside the switch above, so the reconciler
	// and prompt flow are unaffected by the hold.
	if id == agentHoldSessionID && r.Method == http.MethodGet {
		f.agentHoldMu.Lock()
		ch := f.agentHoldBlock
		f.agentHoldMu.Unlock()
		if ch != nil {
			// Crash-safety: the park is bounded by the REQUEST lifetime, not
			// just the latch. A hard-killed run (SIGKILL'd Playwright) leaves
			// dead proxy connections behind; their parked GETs must drain via
			// ctx.Done instead of piling up until a release that may never
			// come. The latch itself stays armed — only release (or the
			// suite-level disarm in web/global-setup.ts) clears it.
			select {
			case <-ch:
			case <-r.Context().Done():
			}
		}
	}

	// New-session cold hold (web/tests/e2e/new-session-reveal.spec.ts): while
	// armed, every message-LIST GET under a ses_new* session (the POST /session
	// id prefix — the draft→send materialization path) blocks until
	// /fixture/new-session-hold/release. This deterministically withholds the
	// cold hydration's messages.batch/messages.loaded completion for the new
	// session while its turn's live events keep streaming — the wedge shape
	// behind the operator-reported blank-viewport bug. Same OUTSIDE-f.mu
	// discipline as the holds above. The guard is EXACTLY the message-LIST
	// shape (action=="message" && len(parts)==3): the exact-GET /message/:mid
	// returns inside the switch above, and the client's only GETs under
	// /session/<sid>/… are Messages/MessagesTail/MessagesBefore (all
	// /session/<sid>/message) plus that exact-GET — nothing else can reach the
	// fall-through, so no unrelated GET shape can ever park on the latch.
	if strings.HasPrefix(id, "ses_new") && action == "message" && len(parts) == 3 && r.Method == http.MethodGet {
		f.newHoldMu.Lock()
		ch := f.newHoldBlock
		f.newHoldMu.Unlock()
		if ch != nil {
			// Crash-safety: same request-bounded park as agentHoldBlock above
			// (dead connections drain via ctx.Done; the latch stays armed
			// until release or the web/global-setup.ts suite-level disarm).
			select {
			case <-ch:
			case <-r.Context().Done():
			}
		}
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	// Honor the backward cursor API (sst/opencode MessageV2.page) like real
	// OpenCode: ?before=<cursor-token>&limit=N returns the N strictly-older
	// messages (chronological), with X-Next-Cursor set to the oldest of the slice
	// when more older history remains. Cursor token = base64url(JSON{id,time})
	// (matches pkg/opencode EncodeMessageCursor). ?limit=N alone = newest-N tail.
	msgs := f.messages[id]
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if before := r.URL.Query().Get("before"); before != "" {
		// OF1 e2e observable: count every backward-cursor list GET (the
		// D-trigger's EnsureOlderMessages is the only caller shaped like
		// this). The atomic ops keep the counter race-free; that this
		// critical section holds f.mu is incidental — readers observe the
		// count via atomic.LoadInt64, never via the mutex.
		atomic.AddInt64(&f.messagesBeforeCount, 1)
		cid, ctime, ok := decodeMessageCursor(before)
		if !ok {
			http.Error(w, "invalid before cursor", http.StatusBadRequest)
			return
		}
		// Strictly-older by (time_created, id) — chronological order preserved.
		var older []messageWithParts
		for _, m := range msgs {
			mt, _ := messageCreatedTime(m)
			mid, _ := m.Info["id"].(string)
			if mt < ctime || (mt == ctime && mid < cid) {
				older = append(older, m)
			}
		}
		if limit <= 0 {
			limit = len(older)
		}
		if len(older) > limit {
			// Newest `limit` of the strictly-older set; X-Next-Cursor = its oldest.
			older = older[len(older)-limit:]
			oldest := older[0]
			oid, _ := oldest.Info["id"].(string)
			otime, _ := messageCreatedTime(oldest)
			w.Header().Set("X-Next-Cursor", encodeMessageCursor(oid, otime))
		}
		writeJSON(w, older)
		return
	}
	// Tail (no cursor): newest N messages, chronological within the window.
	// Mirror real OpenCode's MessageV2.page (message-v2.ts:457-465 + the
	// httpapi handler session.ts:130-144, pinned by upstream
	// httpapi-session.test.ts:955-973): when more history remains beyond the
	// window (len(msgs) > limit), set X-Next-Cursor to the OLDEST tuple of the
	// returned slice; when the tail IS the whole transcript, emit NO header.
	// The aggregator's cold load reads this as the authoritative exhaustion
	// verdict (has-older truthfulness), so the fixture must be faithful here.
	if limit > 0 && len(msgs) > limit {
		msgs = msgs[len(msgs)-limit:]
		oldest := msgs[0]
		oid, _ := oldest.Info["id"].(string)
		otime, _ := messageCreatedTime(oldest)
		if oid != "" {
			w.Header().Set("X-Next-Cursor", encodeMessageCursor(oid, otime))
		}
	}
	writeJSON(w, msgs)
}

// encodeMessageCursor builds the ?before=<token> value: base64url(JSON{id,time})
// (unpadded; keys id then time). Mirrors pkg/opencode.EncodeMessageCursor.
func encodeMessageCursor(id string, timeMs float64) string {
	b, _ := json.Marshal(struct {
		ID   string  `json:"id"`
		Time float64 `json:"time"`
	}{id, timeMs})
	return base64.RawURLEncoding.EncodeToString(b)
}

// decodeMessageCursor parses a ?before token. Returns ok=false on malformed.
func decodeMessageCursor(token string) (id string, timeMs float64, ok bool) {
	b, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return "", 0, false
	}
	var c struct {
		ID   string  `json:"id"`
		Time float64 `json:"time"`
	}
	if json.Unmarshal(b, &c) != nil || c.ID == "" {
		return "", 0, false
	}
	return c.ID, c.Time, true
}

// messageCreatedTime extracts info.time.created (unix-ms) from a fixture message.
func messageCreatedTime(m messageWithParts) (float64, bool) {
	t, _ := m.Info["time"].(map[string]any)
	if t == nil {
		return 0, false
	}
	c, _ := t["created"].(float64)
	return c, c != 0
}

// SeedChronologicalMessages seeds <sid> with n COMPLETED assistant turns in
// chronological order (oldest-first), each with info.time.created set (ascending
// unix-ms) so the backward-cursor paging is exercisable. Measurement/test
// helper only: appends to f.messages; no live emit. Used by the Part-B
// boundary-demand e2e.
func (f *FakeOpenCode) SeedChronologicalMessages(sid string, n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	base := float64(time.Now().UnixMilli())
	out := make([]messageWithParts, 0, n)
	for i := 0; i < n; i++ {
		t := base - float64(n-i)*1000 // ascending: m1 oldest
		id := fmt.Sprintf("cm%d", i+1)
		out = append(out, messageWithParts{
			Info: map[string]any{
				"id": id, "sessionID": sid, "role": "assistant", "agent": "build",
				"time": map[string]any{"created": t, "completed": t + 500},
			},
			Parts: []map[string]any{
				{"id": "cp" + strconv.Itoa(i+1), "sessionID": sid, "messageID": id, "type": "text", "text": "older turn " + strconv.Itoa(i+1)},
			},
		})
	}
	f.messages[sid] = out
	// Register the session in the session list so the aggregator's hydrate
	// (GET /session) admits it into the project store. Without this the
	// project-isolation guard (pkg/web projectScopedFilter: HasSession) drops it
	// and EnsureMessages never runs, so the cold-load never populates resident.
	already := false
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == sid {
			already = true
			break
		}
	}
	if !already {
		f.sessions = append(f.sessions, map[string]any{
			"id": sid, "title": "Chronological " + strconv.Itoa(n),
			"directory": demoDir,
			"time":      map[string]any{"created": base - float64(n)*1000, "updated": base},
		})
	}
}

// SeedOversizedFloorMessages seeds cm1..cmN chronological (same shape as
// SeedChronologicalMessages) EXCEPT the message at 1-based index oversizedIdx,
// which carries TWO ~600 KiB text parts (~1.2 MiB total — over the 1 MiB
// WindowMaxBytes byte budget, while each part stays under the 1 MiB per-PART
// capPartJSON cap so the cold-load ingest stores it verbatim). This is the OF1
// shape: cold tail = newest WindowMaxCount messages INCLUDING the oversized
// one at the tail's oldest edge (the resident-floor boundary) when
// oversizedIdx == n-WindowMaxCount+1; the WINDOW projection excludes it
// (bytesLimited) but the resident store keeps it, so the load-older walk meets
// an oversized anchor AT the resident floor with remote older history (cm1..)
// upstream. Measurement/test helper only: appends to f.messages; no live emit.
func (f *FakeOpenCode) SeedOversizedFloorMessages(sid string, n, oversizedIdx int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	base := float64(time.Now().UnixMilli())
	out := make([]messageWithParts, 0, n)
	for i := 0; i < n; i++ {
		t := base - float64(n-i)*1000 // ascending: cm1 oldest
		id := fmt.Sprintf("cm%d", i+1)
		parts := []map[string]any{
			{"id": "cp" + strconv.Itoa(i+1), "sessionID": sid, "messageID": id, "type": "text", "text": "older turn " + strconv.Itoa(i+1)},
		}
		if i+1 == oversizedIdx {
			// Two ~600 KiB parts: total ~1.2 MiB > 1 MiB WindowMaxBytes
			// (oversized), each part < 1 MiB (survives capPartJSON verbatim).
			big := strings.Repeat("x", 600_000)
			parts = []map[string]any{
				{"id": "cpA" + strconv.Itoa(i+1), "sessionID": sid, "messageID": id, "type": "text", "text": big},
				{"id": "cpB" + strconv.Itoa(i+1), "sessionID": sid, "messageID": id, "type": "text", "text": big},
			}
		}
		out = append(out, messageWithParts{
			Info: map[string]any{
				"id": id, "sessionID": sid, "role": "assistant", "agent": "build",
				"time": map[string]any{"created": t, "completed": t + 500},
			},
			Parts: parts,
		})
	}
	f.messages[sid] = out
	already := false
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == sid {
			already = true
			break
		}
	}
	if !already {
		f.sessions = append(f.sessions, map[string]any{
			"id": sid, "title": "OversizedFloor " + strconv.Itoa(n),
			"directory": demoDir,
			"time":      map[string]any{"created": base - float64(n)*1000, "updated": base},
		})
	}
}

// simulateShell emits a user message containing the command and an assistant
// message with canned shell output.
func (f *FakeOpenCode) simulateShell(sessionID, command string) {
	now := func() float64 { return float64(time.Now().UnixMilli()) }
	f.mu.Lock()
	f.counter++
	n := f.counter
	f.mu.Unlock()
	uid := fmt.Sprintf("sh-u%d", n)
	aid := fmt.Sprintf("sh-a%d", n)
	f.emit("session.status", map[string]any{"sessionID": sessionID, "status": map[string]any{"type": "busy"}})
	userInfo := map[string]any{"id": uid, "sessionID": sessionID, "role": "user", "time": map[string]any{"created": now(), "completed": now()}}
	f.emit("message.updated", map[string]any{"info": userInfo})
	f.emit("message.part.updated", map[string]any{"part": textPart(uid, sessionID, "shp"+strconv.Itoa(n), "$ "+command, now())})
	asst := map[string]any{"id": aid, "sessionID": sessionID, "role": "assistant", "time": map[string]any{"created": now(), "completed": now()}}
	f.emit("message.updated", map[string]any{"info": asst})
	f.emit("message.part.updated", map[string]any{"part": map[string]any{
		"id": "shtool" + strconv.Itoa(n), "sessionID": sessionID, "messageID": aid, "type": "tool", "tool": "bash",
		"state": map[string]any{"status": "completed", "title": command, "output": "fixture shell output for: " + command,
			"input": map[string]any{"command": command},
			"time":  map[string]any{"start": now(), "end": now()}}}})
	f.emit("session.idle", map[string]any{"sessionID": sessionID})
}

func promptText(body map[string]any) string {
	parts, _ := body["parts"].([]any)
	for _, p := range parts {
		if m, ok := p.(map[string]any); ok {
			if t, _ := m["text"].(string); t != "" {
				return t
			}
		}
	}
	return "(empty prompt)"
}

// promptMessageID extracts the caller-supplied OpenCode message id
// (prompt_async's optional `messageID` body field) — vh-solara's queue
// correlation id (Slice 5). Empty when absent (the pre-Slice-5 path; the fake
// then mints its own u%n). Real OpenCode persists the user message with this
// EXACT id (caller-id-wins on v1.17.18); the fake honors it identically.
func promptMessageID(body map[string]any) string {
	mid, _ := body["messageID"].(string)
	return mid
}

// --- event stream + streaming simulation ---

func (f *FakeOpenCode) handleEvent(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "no flush", 500)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")

	ch, unsub := f.subscribe()
	defer unsub()

	fmt.Fprint(w, "data: {\"type\":\"server.connected\",\"properties\":{}}\n\n")
	fl.Flush()

	// Seed an agent todo list (OpenCode TodoWrite) for the demo session so the
	// "Tasks N active · M left" indicator is exercisable in the fixture lane.
	fmt.Fprint(w, `data: {"type":"todo.updated","properties":{"sessionID":"demo","todos":[`+
		`{"id":"t1","content":"Extract the tokenizer","status":"completed"},`+
		`{"id":"t2","content":"Add parser tests","status":"in_progress"},`+
		`{"id":"t3","content":"Wire error recovery","status":"pending"},`+
		`{"id":"t4","content":"Update docs","status":"pending"}]}}`+"\n\n")
	fl.Flush()
	// Subagent todos too, so the parent's Tasks indicator rolls them up.
	fmt.Fprint(w, `data: {"type":"todo.updated","properties":{"sessionID":"sub","todos":[`+
		`{"id":"s1","content":"Grep the codebase for parse()","status":"completed"},`+
		`{"id":"s2","content":"Summarize the matches","status":"in_progress"}]}}`+"\n\n")
	fl.Flush()

	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case payload, ok := <-ch:
			if !ok {
				// The subscriber channel was closed — on this fake that is
				// emit's overflow close-on-full (or an explicit unsubscribe).
				// End the SSE response so the client sees EOF and its
				// reconnect+rehydrate path runs. Without this return the
				// receive yields zero values forever: the handler spins
				// writing empty "data: \n\n" frames (plus heartbeats), the
				// connection looks alive to the idle-timeout client while
				// delivering nothing, and every subscriber stays permanently
				// wedged (the A2 cascade, CI run 36042537218).
				return
			}
			fmt.Fprintf(w, "data: %s\n\n", payload)
			fl.Flush()
		case <-ticker.C:
			fmt.Fprint(w, "data: {\"type\":\"server.heartbeat\",\"properties\":{}}\n\n")
			fl.Flush()
		}
	}
}

func (f *FakeOpenCode) subscribe() (<-chan string, func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	id := f.nextSub
	f.nextSub++
	ch := make(chan string, 64)
	f.subs[id] = ch
	return ch, func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		if c, ok := f.subs[id]; ok {
			close(c)
			delete(f.subs, id)
		}
	}
}

func (f *FakeOpenCode) emit(eventType string, props any) {
	payload, _ := json.Marshal(map[string]any{"type": eventType, "properties": props})
	f.mu.Lock()
	defer f.mu.Unlock()
	// Mirror live status into the busy map so GET /session/status is faithful
	// (a reconnect/reload re-reads it, like real OpenCode).
	if m, ok := props.(map[string]any); ok {
		sid, _ := m["sessionID"].(string)
		if sid != "" {
			switch eventType {
			case "session.status":
				t := ""
				if st, ok := m["status"].(map[string]any); ok {
					t, _ = st["type"].(string)
				}
				if t == "idle" || t == "" {
					delete(f.busy, sid)
				} else {
					f.busy[sid] = t
				}
			case "session.idle", "session.error":
				delete(f.busy, sid)
			}
		}
	}
	for id, ch := range f.subs {
		select {
		case ch <- string(payload):
		default:
			// Overflow of the bounded subscriber channel: counted (Phase A2
			// workload accounting) before the pre-existing close-on-full drop.
			atomic.AddUint64(&f.emitDroppedTotal, 1)
			close(ch)
			delete(f.subs, id)
		}
	}
}

// emitBackpressure is emit with bounded producer backpressure: per subscriber
// it waits up to grace for the bounded channel to regain capacity before
// taking emit's overflow path (counted drop + close + unsubscribe). Returns
// false when cancel fires while waiting (the event was NOT sent; the caller
// must not count it as emitted).
//
// Why: real OpenCode streams events over SSE/TCP — a slow-but-alive consumer
// (the aggregator on a loaded CI runner) backpressures the producer and no
// events are lost. emit's 64-slot close-on-full channel models a DEAD
// connection, but at the mp filler's 1ms cadence (2 events/ms) a mere ~32ms
// consumer stall trips it, silently converting normal scheduler contention
// into a lost event plus a severed connection (the CI-only A2 failures:
// dropped_run>0 in S5, and events emitted during the overflow-triggered
// reconnect gap reach nobody — which is what poisoned retry #2's S2 suffix
// accounting: contiguous frames exactly one 2048-byte chunk short). This
// variant is lossless for any consumer that makes progress within grace;
// only a grace-long wedge severs (the contract pinned by
// TestMPWorkloadOverflowAccounting / TestEventStreamHandlerReturnsAfterOverflowClose).
//
// No busy-map mirroring here: the sustained pump emits only message.* events,
// which emit's mirror never touches.
//
// Send-safety: every close of a subscriber channel happens under f.mu
// (subscribe's unsubscribe, emit's overflow, and the grace-exhaustion path
// below), and sends happen only under f.mu on channels still present in
// f.subs — a channel present in the map can never be closed concurrently.
func (f *FakeOpenCode) emitBackpressure(cancel <-chan struct{}, eventType string, props any, grace time.Duration) bool {
	payload, _ := json.Marshal(map[string]any{"type": eventType, "properties": props})
	// Round 0: non-blocking fan-out to every subscriber, identical to emit.
	f.mu.Lock()
	full := make([]int, 0, len(f.subs))
	for id, ch := range f.subs {
		select {
		case ch <- string(payload):
		default:
			full = append(full, id)
		}
	}
	f.mu.Unlock()
	// Later rounds: retry only the still-full subscribers (already-served ids
	// must not receive a duplicate).
	deadline := time.Now().Add(grace)
	for len(full) > 0 {
		select {
		case <-cancel:
			return false
		default:
		}
		if time.Now().After(deadline) {
			// Grace exhausted: this consumer is wedged, not slow — treat it
			// exactly like emit's overflow (counted drop + close + delete).
			f.mu.Lock()
			for _, id := range full {
				if ch, ok := f.subs[id]; ok {
					atomic.AddUint64(&f.emitDroppedTotal, 1)
					close(ch)
					delete(f.subs, id)
				}
			}
			f.mu.Unlock()
			return true
		}
		time.Sleep(2 * time.Millisecond)
		f.mu.Lock()
		still := full[:0]
		for _, id := range full {
			ch, ok := f.subs[id]
			if !ok {
				continue // closed/unsubscribed elsewhere — nothing to do
			}
			select {
			case ch <- string(payload):
			default:
				still = append(still, id)
			}
		}
		f.mu.Unlock()
		full = still
	}
	return true
}

// simulatePrompt mimics a live turn: append the user message, then stream an
// assistant text part in chunks, then mark it complete. Also persists to the
// message store so a reload reflects the turn.
//
// messageID mirrors real OpenCode's caller-id-wins prompt_async contract: when
// non-empty, the user message is persisted with that EXACT id (vh-solara's
// queue correlation id, Slice 5) so a later GET /session/:sid/message/:mid
// finds it. Empty → the fake mints its own u%n.
func (f *FakeOpenCode) simulatePrompt(sessionID, text, messageID string) {
	now := func() float64 { return float64(time.Now().UnixMilli()) }
	f.mu.Lock()
	f.counter++
	n := f.counter
	// Capture the turn-start reset generation. The deferred session.idle below
	// is gated on this so a [[stall]] goroutine leaked past a /fixture/reset
	// cannot emit a stale idle that cancels a later test's busy turn (the :693
	// flake). See resetGen doc.
	gen := f.resetGen[sessionID]
	f.mu.Unlock()

	userID := messageID
	if userID == "" {
		userID = fmt.Sprintf("u%d", n)
	}
	asstID := fmt.Sprintf("a%d", n)
	upID := fmt.Sprintf("up%d", n)
	apID := fmt.Sprintf("ap%d", n)

	// Mark the session busy for the duration of the turn (drives the sidebar dot).
	f.emit("session.status", map[string]any{"sessionID": sessionID, "status": map[string]any{"type": "busy"}})
	// The trailing session.idle is gated on the turn-start reset generation. A
	// /fixture/reset between this busy emit and the defer bumps resetGen, which
	// suppresses this idle — the reset emits its own idle, and (critically) the
	// stale idle cannot land on a LATER turn's busy window and cancel it. Only
	// the deferred idle is gated; streamAssistant's own trailing idle (normal
	// ~720ms completion, never leaks across tests) is unaffected.
	defer func() {
		f.mu.Lock()
		cur := f.resetGen[sessionID]
		f.mu.Unlock()
		if cur != gen {
			return
		}
		f.emit("session.idle", map[string]any{"sessionID": sessionID})
	}()

	// Agent stamps (G4, queue-policy follow-up): real OpenCode sender-stamps
	// the agent on the user message (the agent the send carried — the FE
	// resolver's live scan relies on this: "user messages are sender-stamped
	// with `agent`, so the live scan is fresh after every send", web/src/
	// agents.ts) and the responding agent on the assistant message (the
	// aggregator's lastAssistantAgent scans exactly that member). The fake
	// stamped NEITHER, so after a delivered turn on a fresh session the send
	// gate's agent resolution pended forever — the B2 e2e policy cell had to
	// run on the seeded `demo` session as a workaround (queue-delivery-
	// custody.spec.ts). "build" is the fixture's default primary agent (the
	// /agent list's first primary; the same hard-stamp the seeded transcripts
	// use).
	userInfo := map[string]any{"id": userID, "sessionID": sessionID, "role": "user", "agent": "build", "time": map[string]any{"created": now(), "completed": now()}}
	userPart := textPart(userID, sessionID, upID, text, now())
	f.appendMessage(sessionID, messageWithParts{Info: userInfo, Parts: []map[string]any{userPart}})
	f.emit("message.updated", map[string]any{"info": userInfo})
	f.emit("message.part.updated", map[string]any{"part": userPart})

	// A prompt containing [[perm]] raises a permission request and pauses there,
	// so the UI's permission card can be exercised.
	if strings.Contains(text, "[[perm]]") {
		pid := fmt.Sprintf("perm%d", n)
		// Mirror real OpenCode's Request shape: a permission category + patterns +
		// metadata (NO type/title), so the card renders detail from these.
		req := map[string]any{
			"id": pid, "sessionID": sessionID,
			"permission": "bash",
			"patterns":   []any{"rm -rf /tmp/scratch"},
			"metadata":   map[string]any{"command": "rm -rf /tmp/scratch"},
			"time":       map[string]any{"created": now()},
		}
		f.mu.Lock()
		f.pendingP[pid] = req
		f.mu.Unlock()
		f.emit("permission.asked", req) // real OpenCode event name
		return
	}
	if strings.Contains(text, "[[ask]]") {
		qid := fmt.Sprintf("que%d", n)
		req := map[string]any{
			"id": qid, "sessionID": sessionID,
			"questions": []map[string]any{{
				// custom omitted on purpose: opencode defaults free-text to enabled
				// (shown unless custom:false), so the card must still offer it.
				"header": "Direction", "question": "Which approach should I take?",
				"multiple": false,
				"options": []map[string]any{
					{"label": "Refactor", "description": "Restructure the existing parser"},
					{"label": "Rewrite", "description": "Start the parser fresh"},
				},
			}},
		}
		f.mu.Lock()
		f.pendingQ[qid] = sessionID
		f.pendingQReq[qid] = req
		f.mu.Unlock()
		f.emit("question.asked", req)
		return
	}

	// A prompt containing [[stall]] stays busy (no assistant message) for a few
	// seconds, so the UI's Stop/abort can be exercised against a hung turn.
	if strings.Contains(text, "[[stall]]") {
		time.Sleep(5 * time.Second)
		return
	}

	f.streamAssistant(sessionID, asstID, apID,
		[]string{"Working on it…", "\n\nDone. Updated ", "`parser.go` ", "and added a test."})
}

// streamAssistant emits an assistant message that streams in chunks, persists
// the final message, then marks the session idle. Shared by a fresh prompt and
// the continuation that follows a question reply.
func (f *FakeOpenCode) streamAssistant(sessionID, asstID, apID string, chunks []string) {
	now := func() float64 { return float64(time.Now().UnixMilli()) }
	// The assistant message carries the responding agent ("build" — the
	// fixture's default primary), matching the seeded transcripts' shape
	// (e.g. demo's m2/m6) and real OpenCode: without the stamp the aggregator
	// seeds no lastAgent and the FE send gate pends on fresh sessions after a
	// delivered turn (see the G4 note in simulatePrompt above).
	asstInfo := map[string]any{"id": asstID, "sessionID": sessionID, "role": "assistant", "agent": "build", "time": map[string]any{"created": now()}}
	f.emit("message.updated", map[string]any{"info": asstInfo})

	// Create the (empty) text part, then stream tokens via message.part.delta —
	// matching real OpenCode (the full message.part.updated only bookends).
	f.emit("message.part.updated", map[string]any{"part": map[string]any{
		"id": apID, "sessionID": sessionID, "messageID": asstID, "type": "text", "text": "",
		"time": map[string]any{"start": now()}}})
	acc := ""
	for _, c := range chunks {
		time.Sleep(180 * time.Millisecond)
		acc += c
		f.emit("message.part.delta", map[string]any{
			"sessionID": sessionID, "messageID": asstID, "partID": apID, "field": "text", "delta": c,
		})
	}

	finalPart := map[string]any{"id": apID, "sessionID": sessionID, "messageID": asstID, "type": "text", "text": acc, "time": map[string]any{"start": now(), "end": now()}}
	asstInfo["time"] = map[string]any{"created": asstInfo["time"].(map[string]any)["created"], "completed": now()}
	// A representative token/cost footprint so the inspector + context meter have data.
	asstInfo["cost"] = 0.0123
	asstInfo["tokens"] = map[string]any{"input": 4200, "output": 380, "cache": map[string]any{"read": 1800, "write": 0}}
	f.appendMessage(sessionID, messageWithParts{Info: asstInfo, Parts: []map[string]any{finalPart}})
	f.emit("message.part.updated", map[string]any{"part": finalPart})
	f.emit("message.updated", map[string]any{"info": asstInfo})
	f.emit("session.idle", map[string]any{"sessionID": sessionID})
}

// fixtureSafeSessionID mirrors the daemon-side safeID character class
// (pkg/web) for session ids used as filesystem path segments by the reset's
// queue-state sweep. Collapsing the same traversal shapes ("", ".", "..")
// keeps a hostile ?session= value from escaping the sessions/ dir.
var fixtureSafeSessionID = regexp.MustCompile(`[^a-zA-Z0-9._-]`)

// resetSessionQueueState returns the reset scope's daemon-side
// queue/delivery-custody state to clean (the serial-e2e de-flaker contract):
//
//  1. FILE: best-effort removal of <demoDir>/.vh-solara/sessions/<sid>/queue.json
//     (+ empty-only rmdir of the session dir — attachments survive, mirroring
//     the daemon's deleteStore contract). This half is deterministic and
//     covers states the live daemon has not materialized (fresh boots, the
//     next fixtureserver process) — the e2e global-setup's cross-run wipe for
//     the WITHIN-run case.
//
//  2. LIVE DAEMON: emit session.deleted for the scope. Every listening
//     aggregator's store drops the session's cached state, and the daemon's
//     queue-GC (FIX-QUEUE-GC-2) reacts to the store's session.delete by
//     running CleanupSession on the scope's project root — tombstoning the
//     loaded queue store (in-memory items included) and removing queue.json.
//     This is the only fixture-reachable lever that clears the daemon's
//     IN-MEMORY registry copy; file deletion alone cannot (load() is
//     lazy-once, so a loaded store would keep serving stale items and even
//     re-save them).
//
//     Delivery-custody state rides in the same file: queue.json carries the
//     per-item Attempts journal (dispatch attempts + transport-class
//     receipts), so removing it resets the journal along with the items — no
//     surviving queue items, no armed ambiguity, no reconcile budget residue.
//     The project-level custody fence artifacts (queue.custody.lock/gen) are
//     deliberately NOT touched: they are project-shared (not per-session)
//     and carry no ambiguity-arming state.
//
//  3. RECREATE: re-emit session.created with the session row so the session
//     list/tree survive for the next consumer — the store's explicitly
//     supported deleted-then-recreated shape (reducers.go: "live
//     session.deleted then session.created"). The re-created id starts fresh
//     (messages re-hydrate from the restored baseline on next open), which is
//     exactly what a reset means.
//
// Reset consumers run between serial e2e tests (no SPA connected) or after a
// test's assertions (cleanup resets), so the delete→recreate blip is not
// observed mid-assertion anywhere in the lane.
func (f *FakeOpenCode) resetSessionQueueState(session string, recreateInfo map[string]any) {
	// In-flight custody sweep FIRST: a prompt-hold-parked turn for this scope
	// is cancelled and JOINED so it can never deliver (persist + emit) into a
	// later test's session state.
	f.resetPromptHoldIfScoped(session)

	// File half. demoDir is the project root the daemon resolves for the
	// fixture's sessions (?dir=), so this is the same path the daemon's
	// queuePath would compute for the scope.
	if demoDir != "" {
		sid := fixtureSafeSessionID.ReplaceAllString(session, "")
		if sid == "" || sid == "." || sid == ".." {
			sid = "_"
		}
		qPath := filepath.Join(demoDir, ".vh-solara", "sessions", sid, "queue.json")
		_ = os.Remove(qPath)
		_ = os.Remove(filepath.Dir(qPath)) // empty-only (os.Remove fails if attachments/ survive)
	}

	// Live-daemon half + recreate.
	f.emit("session.deleted", map[string]any{"info": map[string]any{"id": session}})
	if recreateInfo != nil {
		f.emit("session.created", map[string]any{"info": recreateInfo})
	}
}

// resetPromptHoldIfScoped disarms the one-shot prompt-hold latch when it
// targets the reset scope (armed OR parked), via the cancel-and-JOIN
// ResetPromptHold — the parked turn is dropped, never silently delivered.
// A latch targeting a DIFFERENT session is left alone (scope discipline).
func (f *FakeOpenCode) resetPromptHoldIfScoped(session string) {
	f.promptHoldMu.Lock()
	scoped := (f.promptHoldArmed || f.promptHoldHeld) && f.promptHoldSession == session
	f.promptHoldMu.Unlock()
	if scoped {
		f.ResetPromptHold()
	}
}

// handleFixtureReset restores a session's message list to its seeded baseline,
// clears any mirrored busy status, and emits session.idle. It lets a serial
// Playwright suite absorb leaked [[stall]] busy goroutines and transcript
// accumulation from prior tests so each iteration starts from a clean baseline.
// Test-only infrastructure — never exercised by the shipped binary.
func (f *FakeOpenCode) handleFixtureReset(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	f.mu.Lock()
	// Collect accumulated message IDs (present in the current transcript but
	// NOT in the seeded baseline) BEFORE the restore below overwrites
	// f.messages. These are messages prior tests appended via simulatePrompt
	// (user turns + streamed assistant replies from the prompt-sending tests)
	// that the fixture-side restore clears from f.messages but the AGGREGATOR
	// store (pkg/state — the SPA's snapshot source) still holds. The store's
	// reconcile is upsert-only ("absence never deletes", reconcileMessagesLocked
	// Option A) and EnsureMessages short-circuits on IsMessagesLoaded=true, so a
	// page.goto never re-fetches and the accumulated transcript persists across
	// serial --repeat-each iterations. Emitting message.removed for each (after
	// the unlock, below) is what clears the aggregator store — same
	// aggregator-store-clear rationale as the clearedQ/clearedP emits further
	// down for leaked blocker state.
	baseIDs := map[string]bool{}
	if base, ok := f.baseline[session]; ok {
		for _, m := range base {
			if id, _ := m.Info["id"].(string); id != "" {
				baseIDs[id] = true
			}
		}
	}
	var removedMsgs []string
	for _, m := range f.messages[session] {
		if id, _ := m.Info["id"].(string); id != "" && !baseIDs[id] {
			removedMsgs = append(removedMsgs, id)
		}
	}
	if base, ok := f.baseline[session]; ok {
		f.messages[session] = append([]messageWithParts(nil), base...)
	} else {
		delete(f.messages, session)
	}
	delete(f.busy, session)
	// Invalidate any in-flight [[stall]] turn's deferred session.idle. A leaked
	// stall goroutine (tests 4/9 sleep 5s and do not wait) would otherwise emit
	// a stale idle AFTER this reset — racing a later test's session.status busy
	// and clearing working() mid-turn (the :693 flake: .working-text never
	// appears). The bump makes the stall's defer a no-op; this reset emits its
	// own session.idle below, so no event is lost. (Sibling of the message-
	// accumulation emit above — same aggregator-store-clear rationale, busy
	// axis. resetGen doc in the struct.)
	f.resetGen[session]++
	// Also clear any leaked pending question/permission blocker state for this
	// session. A prior test may have armed an unanswered [[ask]]/[[perm]] that
	// would otherwise mount a PendingInput/permission pill on the next open,
	// polluting session-agnostic assertions (e.g. scroll-follow button.jump
	// counts). These maps are keyed by question/permission ID with sessionID
	// inside the value, so clearing by session requires a value scan. Collect the
	// cleared IDs here (emit cannot run under f.mu — it takes the lock itself).
	var clearedQ, clearedP []string
	for qid, sid := range f.pendingQ {
		if sid == session {
			delete(f.pendingQ, qid)
			delete(f.pendingQReq, qid)
			clearedQ = append(clearedQ, qid)
		}
	}
	for pid, req := range f.pendingP {
		if s, _ := req["sessionID"].(string); s == session {
			delete(f.pendingP, pid)
			clearedP = append(clearedP, pid)
		}
	}
	// Snapshot the session row (archived posture preserved) for the
	// queue-custody reset's session.created re-emit below — read under f.mu
	// because emit() takes the lock itself.
	var recreateInfo map[string]any
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == session {
			recreateInfo = f.withArchivedTime(s)
			break
		}
	}
	f.mu.Unlock()
	// Emit the resolve events so the AGGREGATOR store (pkg/state/store.go — the
	// SPA's snapshot source) drops the leaked blocker too. Clearing only the
	// fixture maps above is NOT sufficient: the aggregator holds the
	// question/permission in its store until a resolve event or a re-hydrate
	// (cold start / reconnect / POST /vh/reload), and the serial e2e suite never
	// re-hydrates between spec files. Without these emits, a leaked
	// [[ask]]/[[perm]] from an earlier spec file (e.g. interactive.spec.ts,
	// which sorts before scroll-follow.spec.ts) arms blockerActive() on every
	// subsequent demo open → the PendingInput blocker card mounts at the stream
	// tail (a second button.jump via PendingInput.tsx:64 once the card scrolls
	// out of view), polluting button.jump count assertions during content
	// reshuffles (scroll-follow tests 7 / :864). question.replied/
	// permission.replied map to KindQuestionClear/KindPermissionClear in the
	// store (store.go:754,721), which clear the store AND forward a
	// question.delete/permission.delete to any connected SPA. (P1-WEB-032/033.)
	for _, qid := range clearedQ {
		f.emit("question.replied", map[string]any{"sessionID": session, "requestID": qid})
	}
	for _, pid := range clearedP {
		f.emit("permission.replied", map[string]any{"sessionID": session, "requestID": pid})
	}
	// Emit message.removed for each accumulated message so the aggregator store
	// (pkg/state) drops it too — same aggregator-store-clear rationale as the
	// question.replied/permission.replied emits above. Clearing only f.messages
	// is NOT sufficient: the aggregator holds the accumulated transcript in its
	// store (EnsureMessages short-circuits on IsMessagesLoaded=true so page.goto
	// never re-fetches, and the store's reconcile is upsert-only so a re-hydrate
	// via POST /vh/reload won't remove them either — "absence never deletes").
	// message.removed maps to KindMessageDelete in the store (translate.go →
	// deleteMessageLocked), which removes the message + its parts and forwards a
	// message.delete to any connected SPA. Without these emits, prompt-sending
	// tests (scroll-follow 4/9/10b/11/12) accumulate user+assistant turns across
	// serial --repeat-each iterations, growing scrollHeight so the
	// scroll-follow geometry (captured bottomClamp) drifts stale by repeat 4+.
	// (Cross-repeat transcript-accumulation flake — sibling of the terminal PTY
	// contamination fix 54703e61; both are serial-suite shared-backend state that
	// the per-test fixture reset must explicitly clear from the aggregator.)
	for _, mid := range removedMsgs {
		f.emit("message.removed", map[string]any{"sessionID": session, "messageID": mid})
	}
	// Notify any connected client the session is idle; a fresh page.goto re-reads
	// the cleared status regardless, so this is belt-and-suspenders.
	f.emit("session.idle", map[string]any{"sessionID": session})
	// Queue/delivery-custody clean (the serial-e2e de-flaker contract — see
	// resetSessionQueueState): file sweep + session.deleted → daemon queue-GC
	// (registry tombstone + queue.json removal, journal included) +
	// session.created recreate. Runs LAST so the store applies the structural
	// delete after this reset's per-message clears above.
	f.resetSessionQueueState(session, recreateInfo)
	writeJSON(w, map[string]any{"reset": session})
}

// handleFixtureBusy marks a session busy and emits session.status so the
// aggregator store (pkg/state) counts it as a running root — surfacing as a
// running badge in the project switcher's activity data (GET /vh/running-sessions).
// Pairs with /fixture/reset (which clears busy). Deterministic and sticky: the
// session stays running until reset, so an e2e can switch away, reopen the
// switcher, and still observe the badge. Test-only infrastructure — never
// exercised by the shipped binary.
func (f *FakeOpenCode) handleFixtureBusy(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	// emit takes the lock itself (and mirrors the status into f.busy), so do NOT
	// hold f.mu here. The aggregator for the session's dir is long-lived in the
	// worker's s.aggs and stays subscribed to /event, so the status reaches it
	// even after the SPA has switched to another workspace.
	f.emit("session.status", map[string]any{
		"sessionID": session,
		"status":    map[string]any{"type": "busy"},
	})
	writeJSON(w, map[string]any{"busy": session})
}

// handleFixtureSlowTail appends or removes a deterministic staged "tail" of
// user messages on a session through the real /event stream. Test-only seam
// for web/tests/e2e/scroll-follow.spec.ts (12a, the restore-landing
// regression): appending stages TALL below-anchor content so the restore
// lands mid-content identically on the COLD store path (delayed message-GET)
// and the WARM aggregator-store path (instant hydration — measured: the warm
// path restores at t≈53ms while the container does not yet overflow, so no
// browser-local timing can stage the landing); removing releases the tail so
// the below-anchor content shrinks inside the viewport and the browser clamps
// the held reader to the exact bottom — the event-driven exact-bottom
// contact under test. Idempotent both ways: append is a no-op when the tail
// is present, remove when absent. The tail ids are non-baseline, so
// /fixture/reset sweeps them like any accumulated turn. Never exercised by
// the shipped binary.
func (f *FakeOpenCode) handleFixtureSlowTail(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	op := r.URL.Query().Get("op")
	rows := 8
	if v := r.URL.Query().Get("rows"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 8 {
			rows = n
		}
	}
	if session == "" || (op != "append" && op != "remove") {
		http.Error(w, "missing session or op (append|remove)", http.StatusBadRequest)
		return
	}
	ids := make([]string, rows)
	for i := range ids {
		ids[i] = fmt.Sprintf("slt%d", i+1)
	}
	f.mu.Lock()
	present := false
	for _, m := range f.messages[session] {
		if id, _ := m.Info["id"].(string); id == ids[0] {
			present = true
			break
		}
	}
	if op == "remove" && present {
		kept := f.messages[session][:0]
		for _, m := range f.messages[session] {
			id, _ := m.Info["id"].(string)
			drop := false
			for _, t := range ids {
				if id == t {
					drop = true
					break
				}
			}
			if !drop {
				kept = append(kept, m)
			}
		}
		f.messages[session] = kept
	}
	f.mu.Unlock()
	if op == "append" && !present {
		now := float64(time.Now().UnixMilli())
		for i, id := range ids {
			info := map[string]any{"id": id, "sessionID": session, "role": "user",
				"time": map[string]any{"created": now, "completed": now}}
			part := textPart(id, session, id+"p", fmt.Sprintf("Staged tail row %d for the restore-landing regression.", i+1), now)
			f.appendMessage(session, messageWithParts{Info: info, Parts: []map[string]any{part}})
			f.emit("message.updated", map[string]any{"info": info})
			f.emit("message.part.updated", map[string]any{"part": part})
		}
	} else if op == "remove" && present {
		for _, id := range ids {
			f.emit("message.removed", map[string]any{"sessionID": session, "messageID": id})
		}
	}
	writeJSON(w, map[string]any{"session": session, "op": op, "tail": present})
}

// handleFixtureIdle emits a turn-terminal session.idle for a session through
// the real /event stream WITHOUT touching the transcript or any other
// bookkeeping — the minimal deterministic busy→idle release for the
// scroll-follow restore-contract e2e (12b: a restored reader whose session's
// turn finishes must not be yanked). /fixture/reset also emits idle but
// mutates the transcript; /fixture/busy + this op give a clean busy→idle
// cycle with zero side effects. Test-only infrastructure — never exercised
// by the shipped binary.
func (f *FakeOpenCode) handleFixtureIdle(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	f.EmitSessionTerminal(session, "session.idle")
	writeJSON(w, map[string]any{"idle": session})
}

// handleFixtureError emits a turn-terminal session.error for a session through
// the real /event stream WITHOUT touching the transcript or any other
// bookkeeping — the deterministic error-activity driver for the TreeRow
// .dot.error e2e (web/tests/e2e/tree-row-dots.spec.ts). Sibling of
// /fixture/idle above (same zero-side-effect contract; the two differ only in
// the terminal event name). WIRE-SHAPE NOTE: a session.status emit must NOT be
// used here — the store normalizes a status type:"error" observation to idle
// (pkg/state normalizeActivity; pinned by the ActivityError carve-out in
// gates_lean_test.go), so the dedicated session.error TERMINAL event is the
// only HTTP-drivable ActivityError source (fleet_selection_test.go: "session.error
// is the ONLY ActivityError source"). Like busy, the error state is cleared by
// /fixture/reset — not via fixture-side state (emit already removed the session
// from the busy map; session.error mirrors nothing), but via the reset's own
// session.idle fan-out (handleFixtureReset), which the aggregator applies as
// an activity error→idle transition. Test-only infrastructure — never
// exercised by the shipped binary.
func (f *FakeOpenCode) handleFixtureError(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	f.EmitSessionTerminal(session, "session.error")
	writeJSON(w, map[string]any{"error": session})
}

// handleFixtureCompactionBurst scripts the incident-shaped end-of-turn
// compaction burst (2026-08-19 stale-rows incident; FE fix 281a2f2+bcc578c,
// server egress filter 9401881) onto a session through the fake's REAL /event
// stream — the same authoritative ingress path production events take. It is
// the fixture-side scripting seam for web/tests/e2e/compaction-burst.spec.ts:
//
//	POST /fixture/compaction-burst?session=<sid>&tag=<unique>&parents=<n>&promote=<k>
//
// Emitted sequence (deterministic order, all via f.emit):
//  1. session.status busy — a live turn starts.
//  2. The REAL live tail: a user message + text part, then an assistant
//     message whose final text part and completed message.updated land last.
//     This assistant message is the session's real newest message.
//  3. THE BURST: `parents` message ids (tag-m0..m{n-1}) that NEVER receive a
//     message.updated during the burst receive part-ONLY
//     message.part.updated frames — COMPLETED tool parts with old time
//     windows, the fork-like re-publication shape (every 3rd parent gets a
//     second part so multi-part shadows are exercised). Because the store
//     holds part-first messages as keyless placeholders appended at order END
//     (pkg/state reducers.go upsertPartLocked → hydration.go
//     insertMessageIDOrdered: keyless sorts +∞), each parent is the NEWEST
//     and therefore INSIDE the egress window (message_window.go: newest is
//     always in-window) — the real Stream-2 sendable filter DELIVERS these
//     frames by design (the "keyless newest message on the live tail" class).
//     The FE must hold them as keyless shadows: never rendered, never ordered.
//  4. PROMOTION: the first `promote` parents receive message.updated with OLD
//     ascending time.created (minutes ago, older than the live tail). The FE
//     promotion path re-slots these ex-shadows into their chronological
//     positions BEFORE the live tail — rendered, but never as tail rows.
//  5. session.idle — the turn ends; the transcript must settle clean.
//
// The handler also PERSISTS the scripted messages into f.messages (keyed info
// for live tail + promoted parents; stub info for unpromoted parents) so the
// established /fixture/reset hygiene removes them: reset diffs f.messages
// against the seeded baseline and emits message.removed for every scripted
// id, clearing both the fixture store and the aggregator store for later
// serial-suite specs. Test-only infrastructure — never exercised by the
// shipped binary.
func (f *FakeOpenCode) handleFixtureCompactionBurst(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	tag := r.URL.Query().Get("tag")
	parents, _ := strconv.Atoi(r.URL.Query().Get("parents"))
	promote, _ := strconv.Atoi(r.URL.Query().Get("promote"))
	if session == "" || tag == "" || parents <= 0 || promote < 0 || promote > parents {
		http.Error(w, "need session, tag, parents>0, 0<=promote<=parents", http.StatusBadRequest)
		return
	}
	now := func() float64 { return float64(time.Now().UnixMilli()) }
	f.mu.Lock()
	f.counter++
	n := f.counter
	f.mu.Unlock()

	// Phase 1 — busy.
	f.emit("session.status", map[string]any{"sessionID": session, "status": map[string]any{"type": "busy"}})

	// Phase 2 — the real live tail (user + completed assistant).
	userID := tag + "-lu"
	asstID := tag + "-la"
	t0 := now()
	userInfo := map[string]any{"id": userID, "sessionID": session, "role": "user", "time": map[string]any{"created": t0, "completed": t0}}
	userPart := textPart(userID, session, tag+"-lup", "Run the end-of-turn migration.", t0)
	f.emit("message.updated", map[string]any{"info": userInfo})
	f.emit("message.part.updated", map[string]any{"part": userPart})
	time.Sleep(40 * time.Millisecond)
	asstInfo := map[string]any{"id": asstID, "sessionID": session, "role": "assistant", "agent": "build",
		"time": map[string]any{"created": now()}}
	f.emit("message.updated", map[string]any{"info": asstInfo})
	asstText := "Migration applied. Compaction sweep finished; the transcript tail stays clean."
	asstPart := textPart(asstID, session, tag+"-lap", asstText, now())
	f.emit("message.part.updated", map[string]any{"part": asstPart})
	// Mirror streamAssistant's real bookend: the final message.part.updated is
	// followed by message.updated carrying time.completed (the settle signal
	// the FE's settled() presentation reads) before the turn ends.
	asstInfo["time"] = map[string]any{"created": asstInfo["time"].(map[string]any)["created"], "completed": now()}
	f.emit("message.updated", map[string]any{"info": asstInfo})
	time.Sleep(40 * time.Millisecond)

	// Phase 3 — THE BURST: part-ONLY re-publications for non-resident parents.
	// No message.updated is emitted for these ids until Phase 4 (and never for
	// the unpromoted remainder). Tool outputs are a few hundred bytes each —
	// incident-shaped completed tool bodies, kept small so the whole burst sits
	// far inside the egress window's 1 MiB byte bound.
	toolBody := func(i int) string {
		return strings.Repeat(fmt.Sprintf("src/pkg%02d/file.go:%d: match line with context\n", i%7, 10+i), 8)
	}
	type scripted struct {
		info    map[string]any   // nil for unpromoted (stub written at persist time)
		parts   []map[string]any // keyed by the parent's own part ids
		created float64
	}
	burst := make([]scripted, parents)
	for i := 0; i < parents; i++ {
		mid := fmt.Sprintf("%s-m%d", tag, i)
		pid := fmt.Sprintf("%s-pt%d", tag, i)
		old := now() - float64((parents-i)*60_000) // old, ascending per i
		part := map[string]any{
			"id": pid, "sessionID": session, "messageID": mid, "type": "tool",
			"callID": fmt.Sprintf("%s-c%d", tag, i), "tool": "grep",
			"state": map[string]any{
				"status": "completed", "title": fmt.Sprintf("search history slice %d", i),
				"input":  map[string]any{"pattern": fmt.Sprintf("token%d", i)},
				"output": toolBody(i),
				"time":   map[string]any{"start": old, "end": old + 800},
			},
		}
		f.emit("message.part.updated", map[string]any{"part": part})
		p := []map[string]any{part}
		if i%3 == 0 {
			// A second part for every 3rd parent: multi-part shadows.
			pid2 := fmt.Sprintf("%s-pt%db", tag, i)
			part2 := map[string]any{
				"id": pid2, "sessionID": session, "messageID": mid, "type": "tool",
				"callID": fmt.Sprintf("%s-c%db", tag, i), "tool": "read",
				"state": map[string]any{
					"status": "completed", "title": fmt.Sprintf("read file slice %d", i),
					"input":  map[string]any{"filePath": fmt.Sprintf("src/pkg%02d/file.go", i%7)},
					"output": "package demo\n\n// re-published historical file body\n",
					"time":   map[string]any{"start": old + 100, "end": old + 600},
				},
			}
			f.emit("message.part.updated", map[string]any{"part": part2})
			p = append(p, part2)
		}
		burst[i] = scripted{parts: p, created: old}
	}

	// Phase 4 — promotion: keyed message.updated for the FIRST `promote`
	// parents, with time.created older than the live tail and ascending with
	// i (m0 oldest), so each promoted ex-shadow must slot chronologically
	// BEFORE the live tail, in ascending-created order.
	time.Sleep(40 * time.Millisecond)
	for i := 0; i < promote; i++ {
		mid := fmt.Sprintf("%s-m%d", tag, i)
		created := now() - float64((parents-i)*60_000)
		info := map[string]any{"id": mid, "sessionID": session, "role": "assistant", "agent": "build",
			"time": map[string]any{"created": created, "completed": created + 900}}
		f.emit("message.updated", map[string]any{"info": info})
		burst[i].info = info
		burst[i].created = created
	}

	// Phase 5 — idle.
	f.emit("session.idle", map[string]any{"sessionID": session})

	// Persist the scripted transcript so /fixture/reset removes it (diff vs
	// seeded baseline emits message.removed per id, clearing the aggregator
	// store too). Unpromoted parents get stub info — their identity exists only
	// for the reset diff; nothing fetches them before the reset.
	f.mu.Lock()
	f.messages[session] = append(f.messages[session],
		messageWithParts{Info: userInfo, Parts: []map[string]any{userPart}},
		messageWithParts{Info: asstInfo, Parts: []map[string]any{asstPart}},
	)
	for i := range burst {
		info := burst[i].info
		if info == nil {
			mid := fmt.Sprintf("%s-m%d", tag, i)
			info = map[string]any{"id": mid, "sessionID": session, "role": "assistant"}
		}
		f.messages[session] = append(f.messages[session], messageWithParts{Info: info, Parts: burst[i].parts})
	}
	f.mu.Unlock()

	writeJSON(w, map[string]any{
		"session": session, "tag": tag, "parents": parents, "promote": promote,
		"user": userID, "assistant": asstID, "turn": n,
		"promoted": func() []string {
			out := []string{}
			for i := 0; i < promote; i++ {
				out = append(out, fmt.Sprintf("%s-m%d", tag, i))
			}
			return out
		}(),
		"unpromoted": func() []string {
			out := []string{}
			for i := promote; i < parents; i++ {
				out = append(out, fmt.Sprintf("%s-m%d", tag, i))
			}
			return out
		}(),
	})
}

// handleFixtureOrphan scripts the "instance died mid-generation" orphaned-tail
// state (2026-08-20 dead-instance incident; FE fix 7b0c31d + 4faad3f,
// unit-proven only until the session-completion e2e specs) onto a session
// through the fake's REAL /event stream — the same authoritative ingress path
// production events take. It is the fixture-side scripting seam for the
// orphan-tail tests in web/tests/e2e/session-completion.spec.ts:
//
//	POST /fixture/orphan?session=<sid>&later=<0|1>
//
// The orphan shape (what a mid-generation death leaves behind — the generating
// opencode process is GONE, so no terminal event will ever come):
//   - a session whose activity transitions busy → idle and then falls SILENT
//     (the session.idle below is the last event the "instance" ever emits);
//   - a user message that completed normally;
//   - an assistant message with NO time.completed whose parts carry time.start
//     but NO time.end — a reasoning part and a text part both cut mid-word.
//     This is the orphaned incomplete tail the SPA must render SETTLED (no
//     streaming engine, no caret, no ticking/fabricated reasoning duration).
//
// later=1 appends a SECOND, fully-completed turn AFTER the death (the operator
// resumed the session later and got a fresh finished turn) — making the
// incomplete assistant MID-HISTORY: the transcript's newest message is a
// different, completed one, so the orphan's settlement must come from the
// POSITIONAL disjunct (MessageParts settled() clause 3), not from any stamp.
//
// Re-arm + /fixture/reset hygiene: scripted ids use the fixed "orph" prefix.
// Re-arming first strips any prior orphan scripting from f.messages and emits
// message.removed for each stripped id (clearing the aggregator store — same
// rationale as handleFixtureReset's fan-out), so the handler is
// idempotent/re-armable; /fixture/reset removes the scripting the same way
// (scratch sessions like `other` have no seeded baseline, so EVERY resident id
// is non-baseline and gets the fan-out). Test-only infrastructure — never
// exercised by the shipped binary.
func (f *FakeOpenCode) handleFixtureOrphan(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	later := r.URL.Query().Get("later") == "1"
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	now := func() float64 { return float64(time.Now().UnixMilli()) }

	// Re-arm hygiene: strip prior orphan-scripted messages (fixture store) and
	// collect their ids so the post-unlock emits clear the aggregator store.
	f.mu.Lock()
	var removedMsgs []string
	kept := f.messages[session][:0]
	for _, m := range f.messages[session] {
		if id, _ := m.Info["id"].(string); strings.HasPrefix(id, "orph") {
			removedMsgs = append(removedMsgs, id)
			continue
		}
		kept = append(kept, m)
	}
	f.messages[session] = kept
	f.mu.Unlock()
	for _, mid := range removedMsgs {
		f.emit("message.removed", map[string]any{"sessionID": session, "messageID": mid})
	}

	// Phase 1 — busy (the turn starts; drives the sidebar dot + activity map).
	f.emit("session.status", map[string]any{"sessionID": session, "status": map[string]any{"type": "busy"}})

	// Phase 2 — the user turn (completes normally).
	t0 := now()
	orphUserInfo := map[string]any{"id": "orph-u", "sessionID": session, "role": "user", "time": map[string]any{"created": t0, "completed": t0}}
	orphUserPart := textPart("orph-u", session, "orph-up", "orphan probe: refactor the wobble engine and explain", t0)
	f.emit("message.updated", map[string]any{"info": orphUserInfo})
	f.emit("message.part.updated", map[string]any{"part": orphUserPart})

	// Phase 3 — the assistant turn that NEVER finishes: message.info has NO
	// time.completed and both trailing parts have time.start with NO time.end
	// (reasoning first, then a text part cut mid-word). This is the orphaned
	// incomplete tail.
	time.Sleep(40 * time.Millisecond)
	orphAsstInfo := map[string]any{"id": "orph-a", "sessionID": session, "role": "assistant", "agent": "build",
		"time": map[string]any{"created": now()}}
	f.emit("message.updated", map[string]any{"info": orphAsstInfo})
	orphReasonPart := map[string]any{"id": "orph-ar", "sessionID": session, "messageID": "orph-a", "type": "reasoning",
		"text": "the wobble engine has three moving parts; first I inspect the flywheel asse", // cut mid-word
		"time": map[string]any{"start": now()}}
	f.emit("message.part.updated", map[string]any{"part": orphReasonPart})
	time.Sleep(40 * time.Millisecond)
	orphTextPart := map[string]any{"id": "orph-at", "sessionID": session, "messageID": "orph-a", "type": "text",
		"text": "I started refactoring the wobble engine. The flywheel is detached from the conne", // cut mid-word
		"time": map[string]any{"start": now()}}
	f.emit("message.part.updated", map[string]any{"part": orphTextPart})

	// Phase 4 — the DEATH: session.idle is the last event the instance ever
	// emits for this turn. Busy clears; no completion bookend will EVER arrive
	// for the assistant above. Silence follows.
	f.emit("session.idle", map[string]any{"sessionID": session})

	// Optional Phase 5 — later=1: a fully-completed RESUMED turn AFTER the
	// death, making the orphan mid-history.
	var lateUserInfo, lateAsstInfo map[string]any
	var lateUserPart, lateAsstPart map[string]any
	if later {
		time.Sleep(40 * time.Millisecond)
		f.emit("session.status", map[string]any{"sessionID": session, "status": map[string]any{"type": "busy"}})
		t1 := now()
		lateUserInfo = map[string]any{"id": "orph-lu", "sessionID": session, "role": "user", "time": map[string]any{"created": t1, "completed": t1}}
		lateUserPart = textPart("orph-lu", session, "orph-lup", "orphan probe: resume and finish the refactor", t1)
		f.emit("message.updated", map[string]any{"info": lateUserInfo})
		f.emit("message.part.updated", map[string]any{"part": lateUserPart})
		time.Sleep(40 * time.Millisecond)
		lateAsstInfo = map[string]any{"id": "orph-la", "sessionID": session, "role": "assistant", "agent": "build",
			"time": map[string]any{"created": now()}}
		f.emit("message.updated", map[string]any{"info": lateAsstInfo})
		lateAsstPart = textPart("orph-la", session, "orph-lt",
			"Resumed cleanly. The wobble engine refactor is complete and the flywheel is reattached.", now())
		f.emit("message.part.updated", map[string]any{"part": lateAsstPart})
		// Normal completion bookend (the contrast with the orphan above): the
		// message gains time.completed AFTER the final part — the settle signal
		// the FE's settled() presentation reads. Then the turn ends idle.
		lateAsstInfo["time"] = map[string]any{"created": lateAsstInfo["time"].(map[string]any)["created"], "completed": now()}
		f.emit("message.updated", map[string]any{"info": lateAsstInfo})
		f.emit("session.idle", map[string]any{"sessionID": session})
	}

	// Persist the scripted transcript so /fixture/reset removes it (diff vs
	// seeded baseline → message.removed per id, clearing the aggregator store
	// too) and any EnsureMessages re-fetch returns the same shape.
	f.mu.Lock()
	f.messages[session] = append(f.messages[session],
		messageWithParts{Info: orphUserInfo, Parts: []map[string]any{orphUserPart}},
		messageWithParts{Info: orphAsstInfo, Parts: []map[string]any{orphReasonPart, orphTextPart}},
	)
	if later {
		f.messages[session] = append(f.messages[session],
			messageWithParts{Info: lateUserInfo, Parts: []map[string]any{lateUserPart}},
			messageWithParts{Info: lateAsstInfo, Parts: []map[string]any{lateAsstPart}},
		)
	}
	f.mu.Unlock()

	writeJSON(w, map[string]any{
		"session": session, "later": later, "user": "orph-u", "orphan": "orph-a",
		"reasoning": "orph-ar", "partial": "orph-at",
		"resumeUser": "orph-lu", "resumeAssistant": "orph-la",
		"stripped": len(removedMsgs),
	})
}

// handleFixtureDelete removes a session entirely from the fake's in-memory
// dataset: deletes it from f.sessions, f.archived, f.busy, and f.messages. This
// simulates a mid-stream DB delete (session gone from /session) so the
// server-side tree reconcile tick (§6.2) can be exercised end-to-end. After the
// delete, GET /session no longer returns the id, and the aggregator's reconcile
// tick will emit a corrective node.remove. Test-only infrastructure.
func (f *FakeOpenCode) handleFixtureDelete(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	f.mu.Lock()
	filtered := f.sessions[:0]
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id != session {
			filtered = append(filtered, s)
		}
	}
	f.sessions = filtered
	delete(f.archived, session)
	delete(f.busy, session)
	delete(f.messages, session)
	f.mu.Unlock()
	// Emit a session.deleted event so the aggregator's event subscriber drops it
	// immediately too (not just on the next reconcile tick). Real OpenCode emits
	// this when a session is hard-deleted.
	//
	// Shape note: {"info":{"id":...}} — TranslatorV1's session.deleted arm
	// (pkg/state/translate.go:148) parses an info envelope; the bare
	// {"sessionID":...} this handler used to emit is silently IGNORED
	// (NormIgnored), so the live purge never fired and only the 5s tree-reconcile
	// tick cleaned the store (found while pinning the agent-hold arm/reset
	// determinism — same trap).
	f.emit("session.deleted", map[string]any{"info": map[string]any{"id": session}})
	writeJSON(w, map[string]any{"deleted": session})
}

// handleFixtureSeedProject seeds count dedicated-directory ROOT sessions on
// demand (POST /fixture/seed-project {"dir":...,"count":N}). Test-only
// infrastructure for specs that must drive a project to ZERO live sessions
// through the REAL /vh/archive cascade: the shared demo dir cannot serve that
// role because archiving it to empty is unrecoverable in-lane (the fake's
// PATCH only SETS time.archived, /fixture/reset never clears f.archived,
// /vh/unarchive is guard-refused in the fixtureserver topology, and the
// store's 30s reinsertion tombstone outlives any rerun) — a spec that archived
// demo sessions would poison every sibling spec in the serial lane.
//
// Contract:
//   - dir (required): the project directory the seeded rows report. It never
//     has to exist on disk (nothing writes there); it only scopes the tree.
//   - count (default 2, clamped 1..8): how many sessions to create.
//   - Re-seeding one dir REPLACES it: prior rows in that dir (and their
//     archived flags / transcripts) are dropped fixture-side, each with a
//     session.deleted emit, so the dir's state is a pure function of the last
//     call. Idempotent-per-dir is therefore not the caller's concern.
//   - Session ids are minted from the global counter and NEVER reused, so a
//     --repeat-each rerun cannot collide with a prior run's 30s store
//     reinsertion tombstone (store.go setArchivedTombstone).
//   - Rows go live through the normal emitter path — one session.created emit
//     per row in the exact shape handleSessionRoot's POST create uses — so the
//     aggregator store upserts and the tree emitter projects them like any
//     real session (no synthetic client-side seeding).
//
// Response: {"dir":...,"sessions":[ids in creation order]}.
func (f *FakeOpenCode) handleFixtureSeedProject(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Dir   string `json:"dir"`
		Count int    `json:"count"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Dir == "" {
		http.Error(w, `bad json or missing "dir"`, http.StatusBadRequest)
		return
	}
	if body.Count < 1 {
		body.Count = 2
	}
	if body.Count > 8 {
		body.Count = 8
	}
	now := float64(time.Now().UnixMilli())
	f.mu.Lock()
	// Replace-per-dir: sweep any prior seed of this dir. The dropped ids are
	// collected under the lock and emitted after the unlock (emit takes f.mu
	// itself — same discipline as handleFixtureAgentHoldReset).
	var dropped []string
	kept := f.sessions[:0]
	for _, s := range f.sessions {
		if d, _ := s["directory"].(string); d == body.Dir {
			if id, _ := s["id"].(string); id != "" {
				dropped = append(dropped, id)
				delete(f.archived, id)
				delete(f.busy, id)
				delete(f.messages, id)
			}
			continue
		}
		kept = append(kept, s)
	}
	f.sessions = kept
	ids := make([]string, 0, body.Count)
	rows := make([]map[string]any, 0, body.Count)
	for i := 0; i < body.Count; i++ {
		f.counter++
		sid := fmt.Sprintf("ses_gseed%d", f.counter)
		// Staggered created times (oldest first) so the tree's time sort is
		// deterministic within one seed batch.
		created := now - float64(body.Count-i)*1000
		rows = append(rows, map[string]any{
			"id": sid, "projectID": "proj", "title": "Ghost seed " + strconv.Itoa(i+1),
			"directory": body.Dir,
			"model":     map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
			"time":      map[string]any{"created": created, "updated": created},
		})
		ids = append(ids, sid)
	}
	f.sessions = append(f.sessions, rows...)
	f.mu.Unlock()
	for _, id := range dropped {
		f.emit("session.deleted", map[string]any{"info": map[string]any{"id": id}})
	}
	for _, row := range rows {
		f.emit("session.created", map[string]any{"info": row})
	}
	writeJSON(w, map[string]any{"dir": body.Dir, "sessions": ids})
}

// agentHoldSessionRow builds the agenthold session row. A ROOT (no parentID)
// with a real model so the composer's model side resolves, timestamps old
// enough to sit among the seeded roots. Fresh `now` per arm so a re-arm after
// a release reads as a genuinely new row for time-sorted UI.
func agentHoldSessionRow(now float64) map[string]any {
	return map[string]any{
		"id": agentHoldSessionID, "projectID": "proj", "title": "Agent evidence hold", "directory": demoDir,
		"model": map[string]any{"providerID": "fake", "id": "dummy", "variant": "default"},
		"time":  map[string]any{"created": now - 6000, "updated": now - 6000},
	}
}

// agentHoldTranscript builds the scripted release-time transcript: one user
// message WITHOUT an agent stamp and one assistant message stamped with the
// `plan` agent (a real primary agent in the fixture's /agent list). The FE
// resolver's live scan (sessionLastAgent, web/src/sync/selectors.ts) reads
// info.agent off ANY message newest-first, so the assistant stamp is the
// evidence that flips the composer from "Resolving agent…" to "@plan".
func agentHoldTranscript(now float64) []messageWithParts {
	return []messageWithParts{
		{
			Info:  map[string]any{"id": "hold-u1", "sessionID": agentHoldSessionID, "role": "user", "time": map[string]any{"created": now - 4000, "completed": now - 4000}},
			Parts: []map[string]any{textPart("hold-u1", agentHoldSessionID, "hold-p1", "Map the deployment topology for the parser service.", now-4000)},
		},
		{
			Info: map[string]any{"id": "hold-a1", "sessionID": agentHoldSessionID, "role": "assistant", "agent": "plan",
				"time":  map[string]any{"created": now - 3900, "completed": now - 3500},
				"model": map[string]any{"providerID": "fake", "modelID": "dummy-think", "variant": "high"}},
			Parts: []map[string]any{textPart("hold-a1", agentHoldSessionID, "hold-p2", "Topology mapped: parser feeds the tokenizer; the fixture harness wraps both. No external calls.", now-3900)},
		},
	}
}

// releaseAgentHoldLatch closes any installed hold latch and disarms it.
// Idempotent. Closing (not nil-then-race) wakes every held GET at once.
func (f *FakeOpenCode) releaseAgentHoldLatch() {
	f.agentHoldMu.Lock()
	ch := f.agentHoldBlock
	f.agentHoldBlock = nil
	f.agentHoldMu.Unlock()
	if ch != nil {
		close(ch)
	}
}

// handleFixtureAgentHoldArm performs a full deterministic (re)arm of the
// agent-evidence-hold session. It is idempotent and order-independent: every
// arm starts from the same fixture-side AND aggregator-visible state, however
// many releases, prompts, or sibling resets happened before. Steps:
//
//  1. Close any stale latch (unblock GETs wedged by a prior arm).
//  2. Fixture-side reset under f.mu: script the release-time transcript
//     (dropping any turns accumulated by prompts since the last arm), clear
//     busy/pending blocker state, bump resetGen (invalidates leaked stall
//     defers — same rationale as handleFixtureReset), drop any existing row,
//     append a fresh one.
//  3. Install the fresh latch BEFORE any emit, so a GET racing the
//     session.created fan-out already blocks.
//  4. Emit session.deleted (only if a row existed — the aggregator store's
//     deleteSessionLocked clears messages, msgLoaded, lastAgent, the
//     cold-seed memo, and the EnsureMessages single-flight latch: BOTH
//     memoization traps the brief warns about) then session.created (fresh
//     re-admit with no lastAgent).
//
// While armed: the row is visible in /session immediately (nonempty tree row
// for the SPA), and the message-LIST GET holds indefinitely — the FE sees no
// window (not provably-empty), so resolveAgentForSession stays `pending` and
// the composer shows "Resolving agent…". Test-only infrastructure.
func (f *FakeOpenCode) handleFixtureAgentHoldArm(w http.ResponseWriter, r *http.Request) {
	f.releaseAgentHoldLatch()
	now := float64(time.Now().UnixMilli())
	row := agentHoldSessionRow(now)

	f.mu.Lock()
	existed := false
	filtered := f.sessions[:0]
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id != agentHoldSessionID {
			filtered = append(filtered, s)
		} else {
			existed = true
		}
	}
	f.sessions = append(filtered, row)
	f.messages[agentHoldSessionID] = agentHoldTranscript(now)
	delete(f.busy, agentHoldSessionID)
	delete(f.archived, agentHoldSessionID)
	for qid, sid := range f.pendingQ {
		if sid == agentHoldSessionID {
			delete(f.pendingQ, qid)
			delete(f.pendingQReq, qid)
		}
	}
	for pid, req := range f.pendingP {
		if s, _ := req["sessionID"].(string); s == agentHoldSessionID {
			delete(f.pendingP, pid)
		}
	}
	f.resetGen[agentHoldSessionID]++
	f.mu.Unlock()

	// Latch first, emits second: any message GET the aggregator spawns off the
	// session.created fan-out (cold-seed or client-open fetch) must already
	// block. (A GET that slipped through in the microsecond window between the
	// stale-latch close above and this install would serve the fresh scripted
	// transcript early; in the serial spec flow nothing is fetching agenthold
	// at arm time — the previous page is closed.)
	f.agentHoldMu.Lock()
	f.agentHoldBlock = make(chan struct{})
	f.agentHoldMu.Unlock()

	if existed {
		// Shape: {"info":{"id":...}} — what TranslatorV1's session.deleted arm
		// parses (pkg/state/translate.go:148). A bare {"sessionID":...} is
		// silently IGNORED (NormIgnored), leaving the aggregator store holding
		// the session's messages/lastAgent/msgLoaded — exactly the stale-state
		// trap that made a re-arm nondeterministic (repeat-run flake).
		f.emit("session.deleted", map[string]any{"info": map[string]any{"id": agentHoldSessionID}})
	}
	f.emit("session.created", map[string]any{"info": row})
	writeJSON(w, map[string]any{"armed": agentHoldSessionID})
}

// handleFixtureAgentHoldRelease releases the evidence hold: held message GETs
// complete and serve the scripted plan-stamped transcript, which the
// aggregator's reconcile turns into message deltas + messages.loaded — the FE
// live scan then resolves the composer to @plan. Idempotent (no-op when not
// armed). No session-list change: the row was already visible from arm.
func (f *FakeOpenCode) handleFixtureAgentHoldRelease(w http.ResponseWriter, r *http.Request) {
	f.releaseAgentHoldLatch()
	writeJSON(w, map[string]any{"released": agentHoldSessionID})
}

// handleFixtureAgentHoldReset is the afterEach hygiene teardown: release any
// hold, remove the session row + transcript + blocker state fixture-side, and
// emit session.deleted so the aggregator store forgets it entirely. After a
// reset the session does not exist at all — sibling specs in the serial suite
// never observe agenthold, making the spec order-independent.
func (f *FakeOpenCode) handleFixtureAgentHoldReset(w http.ResponseWriter, r *http.Request) {
	f.releaseAgentHoldLatch()
	f.mu.Lock()
	existed := false
	filtered := f.sessions[:0]
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id != agentHoldSessionID {
			filtered = append(filtered, s)
		} else {
			existed = true
		}
	}
	f.sessions = filtered
	delete(f.messages, agentHoldSessionID)
	delete(f.busy, agentHoldSessionID)
	delete(f.archived, agentHoldSessionID)
	delete(f.resetGen, agentHoldSessionID)
	for qid, sid := range f.pendingQ {
		if sid == agentHoldSessionID {
			delete(f.pendingQ, qid)
			delete(f.pendingQReq, qid)
		}
	}
	for pid, req := range f.pendingP {
		if s, _ := req["sessionID"].(string); s == agentHoldSessionID {
			delete(f.pendingP, pid)
		}
	}
	f.mu.Unlock()
	if existed {
		// Same info-envelope shape as arm (see the note there).
		f.emit("session.deleted", map[string]any{"info": map[string]any{"id": agentHoldSessionID}})
	}
	writeJSON(w, map[string]any{"reset": agentHoldSessionID})
}

// releaseNewHoldLatch closes any installed new-session-hold latch and disarms
// it. Idempotent. Closing (not nil-then-race) wakes every held message-LIST
// GET at once — the held cold fetches then complete and the aggregator's
// reconcile emits the withheld messages.batch + messages.loaded pair, so the
// fixture returns to the faithful always-delivers behavior for sibling specs.
func (f *FakeOpenCode) releaseNewHoldLatch() {
	f.newHoldMu.Lock()
	ch := f.newHoldBlock
	f.newHoldBlock = nil
	f.newHoldMu.Unlock()
	if ch != nil {
		close(ch)
	}
}

// handleFixtureNewHoldArm arms the new-session cold-hold latch. Idempotent:
// a stale latch from a prior arm (possible only after a crashed spec — the
// matching release normally ran) is closed first so no GET can wedge forever,
// then a fresh sentinel is installed. No fixture-side state to reset: the
// ses_new* sessions the latch governs do not exist yet at arm time (they are
// minted by the spec's own draft→send POST). TEST-ONLY.
func (f *FakeOpenCode) handleFixtureNewHoldArm(w http.ResponseWriter, r *http.Request) {
	f.releaseNewHoldLatch()
	f.newHoldMu.Lock()
	f.newHoldBlock = make(chan struct{})
	f.newHoldMu.Unlock()
	writeJSON(w, map[string]any{"armed": "ses_new*"})
}

// handleFixtureNewHoldRelease releases the new-session cold hold: held
// message-LIST GETs complete (their cold hydration then finishes normally),
// and subsequent GETs pass through unheld until the next arm. Idempotent
// (no-op when not armed). TEST-ONLY.
func (f *FakeOpenCode) handleFixtureNewHoldRelease(w http.ResponseWriter, r *http.Request) {
	f.releaseNewHoldLatch()
	writeJSON(w, map[string]any{"released": "ses_new*"})
}

// handleFixtureCreateHoldArm arms the create-hold mode for the NEXT
// POST /session (one-shot; see CreateMode). ?mode=hold (default) arms the
// delayed-response boundary; ?mode=drop arms the permanently-lost-id
// boundary. Idempotent: a stale latch from a crashed spec is released first
// (newHoldArm discipline). TEST-ONLY — consumed by the Slice-2 browser crux;
// the Slice-1 Go e2e uses SetCreateMode directly.
func (f *FakeOpenCode) handleFixtureCreateHoldArm(w http.ResponseWriter, r *http.Request) {
	mode := CreateCommitThenHoldResponse
	if r.URL.Query().Get("mode") == "drop" {
		mode = CreateCommitThenDropResponse
	}
	f.SetCreateMode(mode)
	armed := "hold"
	if mode == CreateCommitThenDropResponse {
		armed = "drop"
	}
	writeJSON(w, map[string]any{"armed": armed})
}

// handleFixtureCreateHoldRelease releases the create hold: held creates
// deliver their withheld session JSON (delayed-response recovery). Idempotent.
// TEST-ONLY.
func (f *FakeOpenCode) handleFixtureCreateHoldRelease(w http.ResponseWriter, r *http.Request) {
	f.ReleaseCreateHold()
	writeJSON(w, map[string]any{"released": "create"})
}

// handleFixtureCreateHoldReset is the afterEach hygiene teardown: unblock +
// invalidate every held create, disarm the mode, delete hold-minted sessions,
// and clear them from the aggregator store. TEST-ONLY.
func (f *FakeOpenCode) handleFixtureCreateHoldReset(w http.ResponseWriter, r *http.Request) {
	f.ResetCreateHold()
	writeJSON(w, map[string]any{"reset": "create"})
}

// --- prompt-hold latch (queue-delivery-custody e2e) -------------------------

// promptHoldDefaultTTL bounds every armed hold. Generous by design (the e2e
// hold window is seconds), but FINITE: a leaked arm can never wedge a
// simulatePrompt goroutine forever, and expiry CANCELS the turn (never a
// silent delivery).
const promptHoldDefaultTTL = 2 * time.Minute

// ArmPromptHold arms the one-shot hold for session's NEXT normal-mode
// prompt_async turn (TEST-ONLY). ttl <= 0 selects promptHoldDefaultTTL.
// Returns the arm's token (generation), or 0 if the latch is currently
// engaged (a turn is parked OR a prior arm has not been consumed/reset) —
// refusing the re-arm keeps the channel-per-arm generation semantics
// unambiguous (a mid-arm overwrite could orphan the old channels).
func (f *FakeOpenCode) ArmPromptHold(session string, ttl time.Duration) uint64 {
	if ttl <= 0 {
		ttl = promptHoldDefaultTTL
	}
	f.promptHoldMu.Lock()
	defer f.promptHoldMu.Unlock()
	if f.promptHoldHeld || f.promptHoldArmed {
		return 0
	}
	f.promptHoldToken++
	f.promptHoldArmed = true
	f.promptHoldSession = session
	f.promptHoldDeadline = time.Now().Add(ttl)
	f.promptHoldDone = make(chan struct{})
	f.promptHoldCancel = make(chan struct{})
	f.promptHoldParkExit = make(chan struct{})
	f.promptHoldHeld = false
	f.promptHoldReleased = false
	return f.promptHoldToken
}

// promptHoldGate parks the calling (detached prompt_async) goroutine while the
// one-shot hold for sessionID is armed. Returns true to deliver the turn
// normally (unarmed, or released), false to drop it (reset or deadline — the
// turn is cancelled, never silently delivered). The wait is OUTSIDE
// promptHoldMu and ignores the POST request context entirely: the fixture
// owns the clock. Release wins races over cancel/deadline (a double-check
// keeps an already-released turn deliverable even if the timer fired first).
// The parked goroutine closes parkExit when it LEAVES the park (any path) so
// ResetPromptHold can join it, and clears `held` at the same point.
func (f *FakeOpenCode) promptHoldGate(sessionID string) bool {
	f.promptHoldMu.Lock()
	if !f.promptHoldArmed || f.promptHoldSession != sessionID || f.promptHoldHeld {
		f.promptHoldMu.Unlock()
		return true // unarmed for this arrival: deliver immediately
	}
	// One-shot: THIS arrival consumes the arm.
	f.promptHoldArmed = false
	f.promptHoldHeld = true
	done := f.promptHoldDone
	cancel := f.promptHoldCancel
	parkExit := f.promptHoldParkExit
	deadline := f.promptHoldDeadline
	f.promptHoldMu.Unlock()

	defer func() {
		f.promptHoldMu.Lock()
		f.promptHoldHeld = false
		f.promptHoldMu.Unlock()
		close(parkExit)
	}()

	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	select {
	case <-done:
		return true // released: deliver normally
	case <-cancel:
		// Reset raced release — release wins if it already fired.
		select {
		case <-done:
			return true
		default:
		}
		return false
	case <-timer.C:
		// Deadline raced release — same priority.
		select {
		case <-done:
			return true
		default:
		}
		return false // bounded deadline: cancel, never silently deliver
	}
}

// ReleasePromptHold releases a currently-parked turn (it then delivers
// normally). Returns false when nothing is parked or this arm was already
// released (idempotent).
func (f *FakeOpenCode) ReleasePromptHold() bool {
	f.promptHoldMu.Lock()
	defer f.promptHoldMu.Unlock()
	if !f.promptHoldHeld || f.promptHoldReleased || f.promptHoldDone == nil {
		return false
	}
	f.promptHoldReleased = true
	close(f.promptHoldDone)
	return true
}

// ResetPromptHold cancels any armed or parked hold and JOINS a parked
// goroutine's park-exit (outside the mutex) before returning, so a subsequent
// re-arm can never race the previous arm's still-parked turn. Idempotent.
func (f *FakeOpenCode) ResetPromptHold() {
	f.promptHoldMu.Lock()
	parked := f.promptHoldHeld
	var cancel chan struct{}
	var parkExit chan struct{}
	if f.promptHoldCancel != nil && (f.promptHoldArmed || parked) {
		cancel = f.promptHoldCancel
		parkExit = f.promptHoldParkExit
		close(cancel)
	}
	f.promptHoldArmed = false
	f.promptHoldSession = ""
	f.promptHoldDeadline = time.Time{}
	f.promptHoldDone = nil
	f.promptHoldCancel = nil
	f.promptHoldParkExit = nil
	f.promptHoldHeld = false
	f.promptHoldReleased = false
	f.promptHoldMu.Unlock()
	if parked && parkExit != nil {
		<-parkExit // join outside the mutex
	}
}

// PromptHoldWitness returns the coherent latch + delivery witness for session
// (TEST-ONLY): latch state, the prompt_async arrival correlation ids, and the
// persisted user-message ids — both in order with duplicates preserved.
func (f *FakeOpenCode) PromptHoldWitness(session string) map[string]any {
	f.promptHoldMu.Lock()
	out := map[string]any{
		"armed":  f.promptHoldArmed,
		"held":   f.promptHoldHeld,
		"tokens": f.promptHoldToken,
	}
	f.promptHoldMu.Unlock()
	f.mu.Lock()
	arrivals := []string{}
	arrivals = append(arrivals, f.promptArrivalIDs[session]...)
	persisted := []string{}
	persisted = append(persisted, f.persistedUserIDs[session]...)
	f.mu.Unlock()
	// Non-nil empties so the JSON witness carries [] (not null) — the e2e
	// asserts exact equality against empty arrays.
	out["arrivals"] = arrivals
	out["persistedUserIDs"] = persisted
	return out
}

// handleFixturePromptHoldArm arms the one-shot prompt hold for ?session= with
// an optional {"deadlineMs":N} body override.
func (f *FakeOpenCode) handleFixturePromptHoldArm(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST required", http.StatusMethodNotAllowed)
		return
	}
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	ttl := time.Duration(0)
	if body := map[string]any{}; json.NewDecoder(r.Body).Decode(&body) == nil {
		if ms, _ := body["deadlineMs"].(float64); ms > 0 {
			ttl = time.Duration(ms) * time.Millisecond
		}
	}
	tok := f.ArmPromptHold(session, ttl)
	if tok == 0 {
		http.Error(w, `{"error":"a prompt hold is currently parked; release or reset first"}`, http.StatusConflict)
		return
	}
	writeJSON(w, map[string]any{"armed": session, "token": tok})
}

// handleFixturePromptHoldRelease releases the parked turn.
func (f *FakeOpenCode) handleFixturePromptHoldRelease(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST required", http.StatusMethodNotAllowed)
		return
	}
	writeJSON(w, map[string]any{"released": f.ReleasePromptHold()})
}

// handleFixturePromptHoldReset cancels + joins (teardown hygiene).
func (f *FakeOpenCode) handleFixturePromptHoldReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST required", http.StatusMethodNotAllowed)
		return
	}
	f.ResetPromptHold()
	writeJSON(w, map[string]any{"reset": true})
}

// handleFixturePromptHoldState serves the delivery witness (GET). session is
// required — the e2e asserts per-session, not whole-fake.
func (f *FakeOpenCode) handleFixturePromptHoldState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "GET required", http.StatusMethodNotAllowed)
		return
	}
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "missing session", http.StatusBadRequest)
		return
	}
	writeJSON(w, f.PromptHoldWitness(session))
}

// recordPersistedUserLocked appends id to the per-session persisted-user
// witness (duplicates preserved). MUST be called with f.mu held. TEST-ONLY
// observability (see persistedUserIDs): the durable-persistence evidence the
// queue-delivery e2e asserts against, independent of any HTTP response.
func (f *FakeOpenCode) recordPersistedUserLocked(sessionID, id string) {
	if id == "" {
		return
	}
	if f.persistedUserIDs == nil {
		f.persistedUserIDs = map[string][]string{}
	}
	f.persistedUserIDs[sessionID] = append(f.persistedUserIDs[sessionID], id)
}

func (f *FakeOpenCode) appendMessage(sessionID string, m messageWithParts) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.messages[sessionID] = append(f.messages[sessionID], m)
	// Witness (test-only): every USER message committed to the durable
	// in-memory store, id + order + duplicates. Covers simulatePrompt and
	// every other appendMessage caller.
	if role, _ := m.Info["role"].(string); role == "user" {
		if id, _ := m.Info["id"].(string); id != "" {
			f.recordPersistedUserLocked(sessionID, id)
		}
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
