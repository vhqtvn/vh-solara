package cmd

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"

	"github.com/vhqtvn/vh-solara/pkg/oclife"
	"github.com/vhqtvn/vh-solara/pkg/procmgr"
	"github.com/vhqtvn/vh-solara/pkg/tunnel"
	"github.com/vhqtvn/vh-solara/pkg/web"
)

// clientDaemonRuntime carries the state the client-daemon Run closure builds
// and shares across the web-mode setup, the agent daemon wiring, and the
// teardown/health owners. It is constructed by newClientDaemonRuntime from the
// resolved flags/env (the preamble) and the zero-valued hoisted handles; the
// web-mode methods populate it, and KillFunc/HealthCheck read it.
//
// Lifetime: one struct per process. It is heap-allocated (closures passed to
// the web Server and the agent Daemon escape it) which is semantically
// identical to the closure captures it replaces.
type clientDaemonRuntime struct {
	// Preamble-derived config (flags + env).
	cwd        string
	webPort    int
	workerID   string
	workerName string
	headerMap  map[string]string

	// Track the opencode web process (opencode web mode) so we can clean it up on shutdown.
	opencodeWebCmd *exec.Cmd
	// vh mode: the internal `opencode serve` process, plus a cancel for the
	// aggregator goroutine and a handle to the embedded web server.
	opencodeServeCmd *exec.Cmd
	opencodeMu       sync.Mutex // serializes restarts of opencodeServeCmd
	// ocReapDone is closed by the owned-topology reaper goroutine once it has
	// reaped opencodeServeCmd (the SOLE Wait() caller in normal operation).
	// restartOpencode waits on it instead of a racing second Wait(). It is a
	// receive-only view of the current child's reaper-done channel; the
	// restart path hands the shared owned-restart operation a fresh one per
	// replacement child.
	ocReapDone <-chan struct{}
	// ocLife is the worker-local OpenCode lifecycle, served at
	// /vh/opencode/status. nil outside the WebVH arm. It is the decoupling
	// hinge: a fatal OpenCode startup failure is recorded here as a failed
	// state instead of killing the reporting worker.
	ocLife   *oclife.Lifecycle
	vhCancel context.CancelFunc
	// vhCtx is the daemon-lifetime context (created BEFORE the topology
	// arms in setupVHMode / the web-mode branch) that vhCancel tears down.
	// The death watchers are bound to it, so daemon shutdown stops them.
	vhCtx  context.Context
	vhHTTP *http.Server
	// notifyEnroll, when set (notify controller-hub S2), is the web Server's
	// live notify-enrollment provider handed to the tunnel agent — read at
	// every tunnel registration so reconnects advertise the CURRENT source
	// epoch and ownership state. nil in standalone/error postures (the agent
	// then registers without the notify block — the pre-S2 wire shape).
	notifyEnroll func() *tunnel.NotifyEnrollment
	// vhSrv is the vh web Server (set only in the WebOpenChamber case where
	// the daemon builds it). Hoisted to this scope so daemon.KillFunc (after
	// the switch) can cancel + await its owned background goroutines.
	vhSrv *web.Server
	// vhUDS is the optional AF_UNIX listener for /vh/*. Retained for
	// reachability; the original in-closure defers that closed/removed it
	// never fired (os.Exit in KillFunc preempts defers), and serveUnixSocket
	// owns a Serve goroutine that keeps the socket open for the process
	// lifetime — that effective behavior is preserved.
	vhUDS *http.Server
	// Managed-project process manager (torn down alongside OpenCode).
	procMgr       *procmgr.Manager
	procCtxCancel context.CancelFunc

	// WebVH topology state (captured by restartOpencode + the vh hooks).
	external     bool
	opencodeURL  string
	opencodePort int

	// oc-death-watch (S1). ocWatcher watches the detached `opencode serve`
	// child (detect death without reaping; auto-restart through the shared
	// serialized arm). webWatcher watches the `--web opencode` child in
	// DETECTION-ONLY mode (no lifecycle, no auto-restart; its Reap is the
	// sole Wait so the teardown HealthCheck observes the exit). Both are
	// bound to vhCtx. Access to ocWatcher's field is under opencodeMu
	// (set once at boot before serving starts; read by the restart arm's
	// OnDone and autoRestartDetached under the same mutex).
	ocWatcher  *ocDeathWatcher
	webWatcher *ocDeathWatcher
}

// newClientDaemonRuntime resolves the daemon flags + env into the runtime
// preamble fields. The hoisted web-mode handles are left zero (nil) and are
// populated by the setup methods depending on the selected --web mode.
func newClientDaemonRuntime() *clientDaemonRuntime {
	rt := &clientDaemonRuntime{}

	// Parse headers array into map "K: V"
	rt.headerMap = make(map[string]string)
	for _, h := range daemonHeaders {
		parts := strings.SplitN(h, ":", 2)
		if len(parts) == 2 {
			rt.headerMap[strings.TrimSpace(parts[0])] = strings.TrimSpace(parts[1])
		}
	}
	// Registration secret (if the controller requires one). Env wins so it
	// needn't appear in the process args.
	secret := resolveControllerSecret(daemonControllerSecret, os.Getenv, func(msg string) { log.Print(msg) })
	if secret != "" {
		rt.headerMap["X-VH-Worker-Secret"] = secret
	}

	rt.workerID = daemonWorkerID

	cwd, err := os.Getwd()
	if err != nil {
		cwd = "."
	}
	rt.cwd = cwd

	rt.workerName = daemonWorkerName
	if rt.workerName == "" {
		rt.workerName = fmt.Sprintf("Local Devbox (%s)", cwd)
	}

	rt.webPort = daemonWebPort
	return rt
}

// controllerSecretFlagWarning is the one startup warning emitted when
// --controller-secret carries a value. It is a constant on purpose: it is
// never built from the secret.
const controllerSecretFlagWarning = "WARNING: --controller-secret is set: its value is visible in this process's arguments to other processes of the same user. The flag is kept for compatibility; prefer the VH_CONTROLLER_SECRET environment variable."

// resolveControllerSecret returns the registration secret the daemon sends as
// X-VH-Worker-Secret ("" when none). A non-empty VH_CONTROLLER_SECRET wins
// over the flag, so the secret needn't appear in the process args.
//
// getenv is the environment lookup (os.Getenv in production). warn receives
// exactly one warning when flagValue is non-empty: the flag leaves the value
// readable in this process's arguments even when the environment overrides
// it, so the warning keys on the flag alone, never on which route won.
func resolveControllerSecret(flagValue string, getenv func(string) string, warn func(string)) string {
	if flagValue != "" {
		warn(controllerSecretFlagWarning)
	}
	if v := getenv("VH_CONTROLLER_SECRET"); v != "" {
		return v
	}
	return flagValue
}
